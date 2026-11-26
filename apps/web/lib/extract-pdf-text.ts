/**
 * Extracts plain text from a PDF in the browser for AI context. Pages are read
 * sequentially and the result is capped so large documents stay within a
 * reasonable prompt size.
 */
export async function extractPdfText(file: File, maxChars = 12_000): Promise<string> {
	const pdfjs = await import('pdfjs-dist')
	pdfjs.GlobalWorkerOptions.workerSrc = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${pdfjs.version}/pdf.worker.min.mjs`

	const buffer = await file.arrayBuffer()
	const doc = await pdfjs.getDocument({ data: buffer }).promise
	const chunks: string[] = []
	let total = 0

	try {
		for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
			const page = await doc.getPage(pageNumber)
			const content = await page.getTextContent()
			const text = content.items
				.map((item) => ('str' in item ? item.str : ''))
				.join(' ')
				.replace(/\s+/g, ' ')
				.trim()

			if (text) {
				chunks.push(text)
				total += text.length + 2
			}

			page.cleanup()
			if (total >= maxChars) break
		}
	} finally {
		await doc.destroy()
	}

	return chunks.join('\n\n').slice(0, maxChars)
}
