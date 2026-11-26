export type ChatRole = 'system' | 'user' | 'assistant'

export interface ChatMessage {
	role: ChatRole
	content: string
}

interface Provider {
	name: string
	endpoint: string
	apiKey: string
	model: string
	reasoning?: { enabled: boolean }
}

export interface CompletionRequest {
	messages: ChatMessage[]
	maxTokens: number
	temperature: number
	topP: number
	/** Extra instruction used when a response hits the length limit. */
	continuePrompt?: string
	/** Overrides the OpenRouter model (e.g. a non-reasoning model for summaries). */
	openRouterModel?: string
	/** Sent only to OpenRouter. Use { enabled: false } for models that allow it. */
	openRouterReasoning?: { enabled: boolean }
	signal?: AbortSignal
}

interface SseChunk {
	text?: string
	finishReason?: string
	end?: boolean
}

interface ProviderStreamResult {
	emitted: boolean
	finishReason: string | null
}

const DEFAULT_NVIDIA_MODEL = 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'

// Reasoning models can spend most of a small budget on hidden reasoning before
// emitting visible text. When the provider reports `finish_reason: "length"`,
// ask it to continue instead of showing a sentence cut in half.
const MAX_CONTINUATIONS = 2
const CONTINUATION_MAX_TOKENS = 3_000
const CONTINUE_PROMPT =
	'Continue exactly where the previous response stopped. Do not repeat any text, do not add a preamble, and finish the current sentence or bullet concisely.'

function configuredProviders(req: CompletionRequest): Provider[] {
	const openRouterKey = process.env.OPENROUTER_API_KEY ?? ''
	const openRouterModel = process.env.OPENROUTER_MODEL ?? ''
	const nvidiaKey = process.env.NVIDIA_API_KEY ?? ''
	const providers: Provider[] = []

	if (openRouterKey && openRouterModel) {
		providers.push({
			name: 'OpenRouter',
			endpoint: 'https://openrouter.ai/api/v1/chat/completions',
			apiKey: openRouterKey,
			model: req.openRouterModel || openRouterModel,
			reasoning: req.openRouterReasoning,
		})
	}

	if (nvidiaKey) {
		providers.push({
			name: 'NVIDIA',
			endpoint: 'https://integrate.api.nvidia.com/v1/chat/completions',
			apiKey: nvidiaKey,
			model: process.env.NVIDIA_MODEL || DEFAULT_NVIDIA_MODEL,
		})
	}

	return providers
}

/** Parses one OpenAI-style SSE line into a content token / finish reason. */
function parseSseLine(line: string): SseChunk | null {
	const trimmed = line.trim()
	if (!trimmed.startsWith('data:')) return null

	const data = trimmed.slice(5).trim()
	if (!data) return null
	if (data === '[DONE]') return { end: true }

	let parsed: {
		error?: { message?: string }
		choices?: Array<{
			delta?: { content?: string }
			finish_reason?: string | null
		}>
	}
	try {
		parsed = JSON.parse(data)
	} catch {
		return null
	}

	if (parsed.error) throw new Error(parsed.error.message || 'AI provider stream error')

	const choice = parsed.choices?.[0]
	const chunk: SseChunk = {}
	if (typeof choice?.delta?.content === 'string' && choice.delta.content.length > 0) {
		chunk.text = choice.delta.content
	}
	if (typeof choice?.finish_reason === 'string' && choice.finish_reason) {
		chunk.finishReason = choice.finish_reason
	}
	return chunk
}

/** Ensures a continuation does not run into the previous text. */
function withLeadingSpace(previous: string, next: string): string {
	if (!previous || !next) return next
	if (/\s$/.test(previous) || /^\s/.test(next)) return next
	if (/^[,.;:!?)\]}]/.test(next)) return next
	if (/[-/]$/.test(previous)) return next
	return ` ${next}`
}

async function streamProvider(
	provider: Provider,
	messages: ChatMessage[],
	maxTokens: number,
	temperature: number,
	topP: number,
	onToken: (token: string) => void,
	signal?: AbortSignal,
): Promise<ProviderStreamResult> {
	const upstream = await fetch(provider.endpoint, {
		method: 'POST',
		signal,
		headers: {
			Authorization: `Bearer ${provider.apiKey}`,
			Accept: 'text/event-stream',
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({
			model: provider.model,
			messages,
			max_tokens: maxTokens,
			temperature,
			top_p: topP,
			stream: true,
			...(provider.reasoning ? { reasoning: provider.reasoning } : {}),
		}),
	})

	if (!upstream.ok) {
		await upstream.text().catch(() => '')
		throw new Error(`${provider.name} API error ${upstream.status}`)
	}
	if (!upstream.body) throw new Error(`${provider.name} returned no response body`)

	const reader = upstream.body.getReader()
	const decoder = new TextDecoder()
	let buffer = ''
	let complete = false
	let emitted = false
	let finishReason: string | null = null

	const consume = (line: string) => {
		const chunk = parseSseLine(line)
		if (!chunk) return
		if (chunk.end) {
			complete = true
			return
		}
		if (chunk.finishReason) finishReason = chunk.finishReason
		if (chunk.text) {
			emitted = true
			onToken(chunk.text)
		}
	}

	while (!complete) {
		const { done, value } = await reader.read()
		if (done) break
		buffer += decoder.decode(value, { stream: true })
		const lines = buffer.split('\n')
		buffer = lines.pop() ?? ''
		for (const line of lines) {
			consume(line)
			if (complete) break
		}
	}

	buffer += decoder.decode()
	if (!complete && buffer) consume(buffer)

	return { emitted, finishReason }
}

/**
 * Streams an OpenAI-compatible chat completion through the configured providers,
 * emitting newline-delimited SSE events of the shape:
 *   data: {"type":"delta","text":"..."}
 *   data: {"type":"error","message":"..."}
 *   data: {"type":"done"}
 *
 * OpenRouter is tried first; NVIDIA is the fallback. A fallback only happens when
 * the previous provider failed before emitting visible content. If a provider hits
 * its token limit, the partial response is continued up to MAX_CONTINUATIONS times.
 */
export function streamCompletion(req: CompletionRequest): Response {
	const providers = configuredProviders(req)
	if (providers.length === 0) {
		return Response.json(
			{ error: 'No AI provider configured. Set OPENROUTER_API_KEY and OPENROUTER_MODEL.' },
			{ status: 503 },
		)
	}

	const encoder = new TextEncoder()
	const body = new ReadableStream<Uint8Array>({
		async start(controller) {
			const send = (payload: unknown) => {
				try {
					controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
				} catch {
					// Stream already closed.
				}
			}
			const close = () => {
				try {
					controller.close()
				} catch {
					// Stream already closed.
				}
			}
			const ping = setInterval(() => {
				try {
					controller.enqueue(encoder.encode(': ping\n\n'))
				} catch {
					// Stream already closed.
				}
			}, 10_000)

			let emitted = false
			let lastError = 'AI provider unavailable'

			try {
				for (const provider of providers) {
					let accumulated = ''
					let providerEmitted = false

					try {
						for (let attempt = 0; attempt <= MAX_CONTINUATIONS; attempt++) {
							let firstToken = true
							const messages: ChatMessage[] =
								attempt === 0
									? req.messages
									: [
											...req.messages,
											{ role: 'assistant', content: accumulated },
											{ role: 'user', content: req.continuePrompt || CONTINUE_PROMPT },
										]

							const result = await streamProvider(
								provider,
								messages,
								attempt === 0 ? req.maxTokens : CONTINUATION_MAX_TOKENS,
								req.temperature,
								req.topP,
								(token) => {
									let text = token
									if (attempt > 0 && firstToken) {
										firstToken = false
										text = withLeadingSpace(accumulated, text)
									}
									providerEmitted = true
									emitted = true
									accumulated += text
									send({ type: 'delta', text })
								},
								req.signal,
							)

							if (!result.emitted) break
							if (result.finishReason !== 'length') break
						}

						if (!providerEmitted) {
							lastError = `${provider.name} returned an empty response`
							continue
						}

						send({ type: 'done' })
						close()
						return
					} catch (err) {
						if (req.signal?.aborted) {
							close()
							return
						}
						lastError = `${provider.name}: ${err instanceof Error ? err.message : 'request failed'}`
						if (emitted) {
							send({ type: 'error', message: lastError })
							close()
							return
						}
					}
				}

				send({ type: 'error', message: lastError })
				close()
			} finally {
				clearInterval(ping)
			}
		},
	})

	return new Response(body, {
		headers: {
			'Content-Type': 'text/event-stream; charset=utf-8',
			'Cache-Control': 'no-store, no-transform',
			'X-Accel-Buffering': 'no',
		},
	})
}
