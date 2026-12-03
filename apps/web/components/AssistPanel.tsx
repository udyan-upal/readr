'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { FiRefreshCw, FiSend, FiX } from 'react-icons/fi'
import { apiFetch } from '@/lib/api-fetch'

type Tab = 'tldr' | 'chat'

interface AiChatMessage {
	role: 'user' | 'assistant'
	content: string
	/** Display-only failure message; never sent back to the model. */
	error?: boolean
}

interface SavedState {
	summary?: string
	chatHistory?: AiChatMessage[]
}

interface Props {
	open: boolean
	storageKey: string | null
	title: string
	getDocumentText: () => Promise<string>
	onClose: () => void
}

const STORAGE_PREFIX = 'readr:ai:'
const HISTORY_LIMIT = 20
const ERROR_DETAIL_LIMIT = 240

function loadSaved(key: string | null): SavedState {
	if (!key) return {}
	try {
		const raw = localStorage.getItem(STORAGE_PREFIX + key)
		if (!raw) return {}
		const parsed = JSON.parse(raw) as { summary?: unknown; chatHistory?: unknown }
		const summary = typeof parsed.summary === 'string' ? parsed.summary : ''
		const chatHistory = Array.isArray(parsed.chatHistory)
			? parsed.chatHistory.filter((item): item is AiChatMessage => {
					if (!item || typeof item !== 'object') return false
					const { role, content } = item as { role?: unknown; content?: unknown }
					const isError = (item as { error?: unknown }).error === true
					return (
						!isError && (role === 'user' || role === 'assistant') && typeof content === 'string'
					)
				})
			: []
		return { summary, chatHistory }
	} catch {
		return {}
	}
}

function persist(key: string | null, state: SavedState) {
	if (!key) return
	try {
		localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(state))
	} catch {
		// Storage may be full or blocked; AI content is still usable in-session.
	}
}

function errorText(err: unknown, fallback: string): string {
	if (!(err instanceof Error) || !err.message) return fallback
	return `${fallback} ${err.message.slice(0, ERROR_DETAIL_LIMIT)}`
}

export default function AssistPanel({ open, storageKey, title, getDocumentText, onClose }: Props) {
	const [tab, setTab] = useState<Tab>('tldr')
	const [summary, setSummary] = useState('')
	const [summaryGenerating, setSummaryGenerating] = useState(false)
	const [summaryError, setSummaryError] = useState('')
	const [chatHistory, setChatHistory] = useState<AiChatMessage[]>([])
	const [chatGenerating, setChatGenerating] = useState(false)
	const [chatInput, setChatInput] = useState('')

	const summaryAbortRef = useRef<AbortController | null>(null)
	const chatAbortRef = useRef<AbortController | null>(null)
	const storageKeyRef = useRef<string | null>(storageKey)
	const messagesRef = useRef<HTMLDivElement | null>(null)
	const inputRef = useRef<HTMLTextAreaElement | null>(null)

	storageKeyRef.current = storageKey

	// Load the saved summary/chat whenever the document changes.
	useEffect(() => {
		summaryAbortRef.current?.abort()
		chatAbortRef.current?.abort()
		summaryAbortRef.current = null
		chatAbortRef.current = null

		const saved = loadSaved(storageKey)
		setSummary(saved.summary ?? '')
		setChatHistory(saved.chatHistory ?? [])
		setSummaryGenerating(false)
		setSummaryError('')
		setChatGenerating(false)
		setChatInput('')
		setTab('tldr')
	}, [storageKey])

	useEffect(
		() => () => {
			summaryAbortRef.current?.abort()
			chatAbortRef.current?.abort()
		},
		[],
	)

	// Warm the document text while the panel is open so the first request is fast.
	useEffect(() => {
		if (!open) return
		void getDocumentText().catch(() => {})
	}, [open, getDocumentText])

	useEffect(() => {
		const el = messagesRef.current
		if (el) el.scrollTop = el.scrollHeight
	}, [chatHistory])

	const resizeInput = useCallback(() => {
		const el = inputRef.current
		if (!el) return
		el.style.height = 'auto'
		el.style.height = `${Math.min(120, el.scrollHeight)}px`
	}, [])

	useEffect(() => {
		resizeInput()
	}, [chatInput, resizeInput])

	const streamAi = useCallback(
		async (
			mode: 'summary' | 'chat',
			messages: AiChatMessage[],
			onText: (text: string) => void,
			signal: AbortSignal,
		): Promise<string> => {
			const context = await getDocumentText()
			if (signal.aborted) throw new DOMException('Aborted', 'AbortError')

			const res = await apiFetch('/api/ai', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ mode, title, context, messages }),
				signal,
			})

			if (!res.ok) {
				let message = `AI request failed (${res.status})`
				try {
					const data = (await res.json()) as { error?: string }
					if (typeof data.error === 'string' && data.error.trim()) message = data.error
				} catch {
					// Keep the status-based message.
				}
				throw new Error(message)
			}
			if (!res.body) throw new Error('AI returned no response body')

			const reader = res.body.getReader()
			const decoder = new TextDecoder()
			let buffer = ''
			let text = ''
			let done = false

			const processLine = (line: string) => {
				const trimmed = line.trim()
				if (!trimmed.startsWith('data:')) return
				const data = trimmed.slice(5).trim()
				if (!data) return
				const payload = JSON.parse(data) as {
					type?: string
					text?: string
					message?: string
				}
				if (payload.type === 'delta' && typeof payload.text === 'string') {
					text += payload.text
					onText(text)
				} else if (payload.type === 'error') {
					throw new Error(payload.message || 'AI provider error')
				} else if (payload.type === 'done') {
					done = true
				}
			}

			while (!done) {
				const { done: readerDone, value } = await reader.read()
				if (readerDone) break
				buffer += decoder.decode(value, { stream: true })
				const lines = buffer.split('\n')
				buffer = lines.pop() ?? ''
				for (const line of lines) processLine(line)
			}

			buffer += decoder.decode()
			if (buffer) processLine(buffer)

			if (!text.trim()) throw new Error('AI returned an empty response')
			return text
		},
		[getDocumentText, title],
	)

	const generateSummary = useCallback(async () => {
		if (summaryGenerating) return
		summaryAbortRef.current?.abort()
		const controller = new AbortController()
		summaryAbortRef.current = controller

		const previous = summary
		setSummaryGenerating(true)
		setSummaryError('')
		setSummary('')

		try {
			const text = await streamAi('summary', [], (value) => setSummary(value), controller.signal)
			setSummary(text)
			persist(storageKeyRef.current, {
				summary: text,
				chatHistory: chatHistory.filter((message) => !message.error),
			})
		} catch (err) {
			if (!controller.signal.aborted) {
				setSummary(previous)
				setSummaryError(errorText(err, 'Couldn’t create a summary. Please try again.'))
			}
		} finally {
			if (summaryAbortRef.current === controller) {
				summaryAbortRef.current = null
				setSummaryGenerating(false)
			}
		}
	}, [chatHistory, summary, summaryGenerating, streamAi])

	const sendChat = useCallback(async () => {
		const question = chatInput.trim()
		if (!question || chatGenerating) return

		chatAbortRef.current?.abort()
		const controller = new AbortController()
		chatAbortRef.current = controller

		const nextHistory: AiChatMessage[] = [
			...chatHistory.filter((message) => !message.error),
			{ role: 'user', content: question },
		]
		setChatInput('')
		setChatGenerating(true)
		setChatHistory([...nextHistory, { role: 'assistant', content: '' }])

		try {
			const answer = await streamAi(
				'chat',
				nextHistory,
				(text) => {
					setChatHistory((prev) => {
						const copy = [...prev]
						copy[copy.length - 1] = { role: 'assistant', content: text }
						return copy
					})
				},
				controller.signal,
			)
			const finalHistory = [...nextHistory, { role: 'assistant' as const, content: answer }]
			const trimmed =
				finalHistory.length > HISTORY_LIMIT ? finalHistory.slice(-HISTORY_LIMIT) : finalHistory
			setChatHistory(trimmed)
			persist(storageKeyRef.current, { summary, chatHistory: trimmed })
		} catch (err) {
			if (!controller.signal.aborted) {
				const message = errorText(err, 'Could not answer right now.')
				setChatHistory((prev) => {
					const copy = [...prev]
					copy[copy.length - 1] = { role: 'assistant', content: message, error: true }
					return copy
				})
			}
		} finally {
			if (chatAbortRef.current === controller) {
				chatAbortRef.current = null
				setChatGenerating(false)
			}
		}
	}, [chatGenerating, chatHistory, chatInput, streamAi, summary])

	const clearChat = useCallback(() => {
		chatAbortRef.current?.abort()
		chatAbortRef.current = null
		setChatGenerating(false)
		setChatHistory([])
		setChatInput('')
		persist(storageKeyRef.current, { summary, chatHistory: [] })
	}, [summary])

	const showEmptySummary = !summary && !summaryGenerating

	return (
		<aside className={`assist-panel${open ? ' open' : ''}`} aria-label="Assist">
			<div className="assist-header">
				<div className="assist-tabs" role="tablist" aria-label="Assist tabs">
					<button
						type="button"
						role="tab"
						aria-selected={tab === 'tldr'}
						className={`assist-tab-btn${tab === 'tldr' ? ' active' : ''}`}
						onClick={() => setTab('tldr')}
					>
						tl;dr
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={tab === 'chat'}
						className={`assist-tab-btn${tab === 'chat' ? ' active' : ''}`}
						onClick={() => setTab('chat')}
					>
						Ask
					</button>
				</div>
				<div className="assist-header-actions">
					{tab === 'chat' && (
						<button
							type="button"
							className="assist-new-chat"
							onClick={clearChat}
							disabled={chatHistory.length === 0 && !chatGenerating}
							title="Delete this document's chat history and start over"
						>
							New chat
						</button>
					)}
					<button
						type="button"
						className="assist-close"
						onClick={onClose}
						aria-label="Close assist panel"
					>
						<FiX size={15} />
					</button>
				</div>
			</div>

			<section className={`assist-tab${tab === 'tldr' ? ' active' : ''}`} role="tabpanel">
				<div className="assist-summary-body">
					{showEmptySummary ? (
						<div className="assist-summary-empty">
							<h3>{summaryError ? 'Something went wrong' : 'The key ideas, in a few bullets'}</h3>
							<p>
								{summaryError || 'Create a quick summary of this document whenever you’re ready.'}
							</p>
							<button type="button" className="btn-primary" onClick={() => void generateSummary()}>
								{summaryError ? 'Try again' : 'Generate summary'}
							</button>
						</div>
					) : (
						<p className="assist-status" role="status" aria-live="polite">
							{summaryGenerating ? 'Creating your summary…' : summaryError}
						</p>
					)}

					<div className="assist-summary-text">
						<span>{summary}</span>
						{summaryGenerating && <span className="assist-cursor">|</span>}
					</div>

					{summary && !summaryGenerating && (
						<div className="assist-summary-footer">
							<button
								type="button"
								className="assist-secondary"
								onClick={() => void generateSummary()}
							>
								<FiRefreshCw size={13} />
								Regenerate
							</button>
						</div>
					)}
				</div>
			</section>

			<section className={`assist-tab${tab === 'chat' ? ' active' : ''}`} role="tabpanel">
				<div className="assist-chat-body">
					<div className="assist-chat-messages" ref={messagesRef}>
						{chatHistory.length === 0 ? (
							<div className="assist-chat-empty">Ask about the document or anything else.</div>
						) : (
							chatHistory.map((message, index) => {
								const streaming =
									chatGenerating && index === chatHistory.length - 1 && message.role === 'assistant'
								return (
									<div
										key={index}
										className={`assist-chat-message ${message.role}${streaming ? ' streaming' : ''}${message.error ? ' error' : ''}`}
									>
										{message.content}
									</div>
								)
							})
						)}
					</div>
					<form
						className="assist-chat-form"
						onSubmit={(e) => {
							e.preventDefault()
							void sendChat()
						}}
					>
						<textarea
							ref={inputRef}
							rows={1}
							placeholder="Ask about this document…"
							value={chatInput}
							onChange={(e) => setChatInput(e.target.value)}
							onKeyDown={(e) => {
								if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
								e.preventDefault()
								void sendChat()
							}}
						/>
						<button
							type="submit"
							className="assist-send"
							aria-label="Send message"
							title="Send message"
							disabled={chatGenerating || !chatInput.trim()}
						>
							<FiSend size={16} />
						</button>
					</form>
				</div>
			</section>
		</aside>
	)
}
