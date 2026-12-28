import { BaseDocumentCompressor } from '@langchain/core/retrievers/document_compressors';
import { Document } from '@langchain/core/documents';
import { normalizeOpenRouterBaseUrl, sanitizeSessionId } from '../shared/openRouterHelpers';

export interface OpenRouterRerankerOptions {
	baseUrl?: string;
	topN?: number;
	provider?: Record<string, unknown>;
	sessionId?: string;
	user?: string;
	fallbackOnError?: boolean;
}

export class OpenRouterRerankerAdapter extends BaseDocumentCompressor {
	constructor(
		private apiKey: string,
		private model: string,
		private siteUrl: string,
		private appName: string,
		private options: OpenRouterRerankerOptions = {},
	) {
		super();
	}

	async compressDocuments(documents: Document[], query: string): Promise<Document[]> {
		if (!Array.isArray(documents) || documents.length === 0) {
			return [];
		}

		const topN =
			typeof this.options.topN === 'number' && this.options.topN > 0
				? Math.floor(this.options.topN)
				: undefined;

		if (!query || !query.trim()) {
			return topN ? documents.slice(0, topN) : documents;
		}

		const baseUrl = normalizeOpenRouterBaseUrl(this.options.baseUrl);
		const sessionId = sanitizeSessionId(this.options.sessionId);

		const headers: Record<string, string> = {
			Authorization: `Bearer ${this.apiKey}`,
			'Content-Type': 'application/json',
			'HTTP-Referer': this.siteUrl,
			'X-Title': this.appName,
			'X-OpenRouter-Title': this.appName,
		};
		if (sessionId) {
			headers['x-session-id'] = sessionId;
		}

		const body: Record<string, unknown> = {
			model: this.model,
			query,
			documents: documents.map((doc) => doc.pageContent),
		};

		if (topN) {
			body.top_n = topN;
		}
		if (this.options.provider && Object.keys(this.options.provider).length > 0) {
			body.provider = this.options.provider;
		}
		if (sessionId) {
			body.session_id = sessionId;
		}
		if (this.options.user && this.options.user.trim()) {
			body.user = this.options.user.trim();
		}

		try {
			const response = await fetch(`${baseUrl}/rerank`, {
				method: 'POST',
				headers,
				body: JSON.stringify(body),
			});

			if (!response.ok) {
				const error = await response.text();
				throw new Error(`OpenRouter API Error: ${response.status} - ${error}`);
			}

			const result = await response.json();
			const rankedDocs: Document[] = [];

			for (const item of result.results || result.data || []) {
				const originalDoc = documents[item.index];
				if (!originalDoc) continue;
				rankedDocs.push(
					new Document({
						pageContent: originalDoc.pageContent,
						metadata: {
							...originalDoc.metadata,
							relevanceScore: item.relevance_score,
						},
					}),
				);
			}
			return rankedDocs;
		} catch (error) {
			if (this.options.fallbackOnError === true) {
				return topN ? documents.slice(0, topN) : documents;
			}
			throw error;
		}
	}
}
