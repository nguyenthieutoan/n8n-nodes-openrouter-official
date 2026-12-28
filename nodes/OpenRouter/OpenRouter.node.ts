import {
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	ILoadOptionsFunctions,
	INodePropertyOptions,
	INodeListSearchResult,
	NodeOperationError,
} from 'n8n-workflow';
import {
	buildFallbackModelsList,
	buildOpenRouterHeaders,
	buildOpenRouterProviderObject,
	extractModelId,
	loadOpenRouterModelEndpoints,
	normalizeOpenRouterBaseUrl,
	parseCsvOrNewlineList,
	sanitizeSessionId,
	type OpenRouterCredentials,
} from '../shared/openRouterHelpers';

export function extractImageUrls(input: any): string[] {
	if (!input) return [];

	if (Array.isArray(input)) {
		return input
			.map((item) => extractImageUrls(item))
			.reduce((acc: string[], val: string[]) => acc.concat(val), [])
			.filter(Boolean);
	}

	if (typeof input !== 'string') {
		input = String(input);
	}

	const trimmed = input.trim();
	if (!trimmed) return [];

	// 1. JSON array string: ["https://...", "https://..."]
	if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
		try {
			const parsed = JSON.parse(trimmed);
			if (Array.isArray(parsed)) {
				return extractImageUrls(parsed);
			}
		} catch {
			// Fallback if JSON.parse fails (e.g. single-quoted array)
		}
	}

	// 2. Data URL: never split on commas
	if (trimmed.startsWith('data:')) {
		return [trimmed];
	}

	// 3. Newline-separated URLs
	if (/[\r\n]/.test(trimmed)) {
		return trimmed
			.split(/[\r\n]+/)
			.map((line: string) => line.trim().replace(/^['"\[\]]+|['"\[\],]+$/g, '').trim())
			.filter((u: string) => u.length > 0);
	}

	// 4. Single URL without whitespace (preserves query params, commas in signed URLs)
	if (/^https?:\/\/\S+$/i.test(trimmed)) {
		const clean = trimmed.replace(/^['"\[\]]+|['"\[\]]+$/g, '').trim();
		return clean ? [clean] : [];
	}

	// 5. Fallback for space/comma separated URLs: extract http/https/data links
	const urlRegex = /(https?:\/\/[^\s,"'<>\[\]]+|data:[^\s"'<>\[\]]+)/gi;
	const matches = trimmed.match(urlRegex);
	if (matches && matches.length > 0) {
		return matches;
	}

	// 6. Generic fallback: remove brackets/quotes and split by comma or whitespace
	const cleaned = trimmed.replace(/[\[\]"'`]/g, ' ');
	return cleaned
		.split(/[\r\n,]+/)
		.map((u: string) => u.trim())
		.filter((u: string) => u.length > 0);
}

function resolveFileMime(mimeType: string, ext: string): string {
	if (mimeType && mimeType !== 'application/octet-stream') {
		return mimeType;
	}
	switch (ext) {
		case 'pdf':
			return 'application/pdf';
		case 'txt':
		case 'log':
			return 'text/plain';
		case 'csv':
			return 'text/csv';
		case 'md':
		case 'markdown':
			return 'text/markdown';
		case 'json':
			return 'application/json';
		case 'xml':
			return 'application/xml';
		case 'yaml':
		case 'yml':
			return 'text/yaml';
		case 'docx':
			return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
		case 'xlsx':
			return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
		case 'pptx':
			return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
		case 'doc':
			return 'application/msword';
		case 'xls':
			return 'application/vnd.ms-excel';
		case 'ppt':
			return 'application/vnd.ms-powerpoint';
		default:
			return mimeType || 'application/octet-stream';
	}
}

function resolveAudioFormat(mimeType: string, ext: string): string {
	const supportedFormats = ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'weba', 'opus', 'pcm'];
	if (supportedFormats.includes(ext)) {
		return ext;
	}
	if (mimeType.includes('wav')) return 'wav';
	if (mimeType.includes('ogg')) return 'ogg';
	if (mimeType.includes('m4a') || mimeType.includes('mp4')) return 'm4a';
	if (mimeType.includes('aac')) return 'aac';
	if (mimeType.includes('flac')) return 'flac';
	if (mimeType.includes('webm')) return 'weba';
	if (mimeType.includes('opus')) return 'opus';
	return 'mp3';
}

export function buildMediaContent(
	binaryData: any,
	binaryDataBuffer: Buffer,
	fileName?: string,
	contentType: 'auto' | 'file' | 'image' | 'audio' | 'video' = 'auto',
): any {
	const mimeType = (binaryData?.mimeType || '').toLowerCase();
	const ext = (binaryData?.fileExtension || '').toLowerCase() || (fileName ? fileName.split('.').pop()?.toLowerCase() : '') || '';
	const base64Data = binaryDataBuffer.toString('base64');
	const filename = fileName || binaryData?.fileName || 'document';

	// Determine actual target type
	let targetType = contentType;
	if (targetType === 'auto') {
		if (
			mimeType.startsWith('audio/') ||
			['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'weba', 'opus', 'pcm'].includes(ext)
		) {
			targetType = 'audio';
		} else if (
			mimeType.startsWith('video/') ||
			['mp4', 'webm', 'mov', 'avi', 'mkv', 'flv', 'wmv'].includes(ext)
		) {
			targetType = 'video';
		} else if (
			mimeType.startsWith('image/') ||
			['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'svg', 'tiff'].includes(ext)
		) {
			targetType = 'image';
		} else {
			// PDF, TXT, CSV, JSON, DOCX, XLSX, and all other documents/binaries
			targetType = 'file';
		}
	}

	// 1. Audio files -> input_audio schema
	if (targetType === 'audio') {
		const format = resolveAudioFormat(mimeType, ext);
		return {
			type: 'input_audio',
			input_audio: {
				data: base64Data,
				format,
			},
		};
	}

	// 2. Video files -> video_url schema
	if (targetType === 'video') {
		const videoMime = mimeType.startsWith('video/') ? mimeType : (ext ? `video/${ext}` : 'video/mp4');
		return {
			type: 'video_url',
			video_url: {
				url: `data:${videoMime};base64,${base64Data}`,
			},
		};
	}

	// 3. Image files -> image_url schema
	if (targetType === 'image') {
		const imageMime = mimeType.startsWith('image/') ? mimeType : (ext ? `image/${ext === 'jpg' ? 'jpeg' : ext}` : 'image/jpeg');
		return {
			type: 'image_url',
			image_url: {
				url: `data:${imageMime};base64,${base64Data}`,
			},
		};
	}

	// 4. File / Document (PDF, TXT, MD, CSV, JSON, DOCX, XLSX, etc.) -> file schema with raw bytes
	const fileMime = resolveFileMime(mimeType, ext);
	return {
		type: 'file',
		file: {
			filename,
			file_data: `data:${fileMime};base64,${base64Data}`,
		},
	};
}

export function buildProviderRouting(options: any): { provider?: Record<string, unknown>; service_tier?: string } {
	return buildOpenRouterProviderObject(options);
}

export class OpenRouter implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'OpenRouter',
		name: 'openRouter',
		icon: { light: 'file:openrouter.svg', dark: 'file:openrouter.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"]}}',
		description: 'Consume OpenRouter API',
		defaults: {
			name: 'OpenRouter',
		},
		inputs: ['main'],
		outputs: ['main'],
		credentials: [
			{
				name: 'openRouterCommunityApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Chat / Generate Text',
						value: 'message',
						description: 'Generate text using a language model',
						action: 'Generate text',
					},
					{
						name: 'Analyze Content (Multimodal & Documents)',
						value: 'analyze',
						description: 'Analyze text, documents (PDF), images, audio or video using a supported multimodal model',
						action: 'Analyze content',
					},
				],
				default: 'message',
			},
			{
				displayName: 'Model Name or ID',
				name: 'model',
				type: 'resourceLocator',
				default: { mode: 'list', value: '' },
				required: true,
				description: 'Choose from the list, or specify an ID',
				typeOptions: {
					loadOptionsDependsOn: ['operation'],
				},
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						typeOptions: {
							searchListMethod: 'searchModels',
							searchable: true,
						},
					},
					{
						displayName: 'ID',
						name: 'id',
						type: 'string',
						validation: [
							{
								type: 'regex',
								properties: {
									regex: '.*',
									errorMessage: 'Not a valid model ID',
								},
							},
						],
					},
				],
			},
			{
				displayName: 'User Prompt',
				name: 'prompt',
				type: 'string',
				default: '',
				required: true,
				description: 'The text prompt or question to send to the model',
			},
			{
				displayName: 'Media Source',
				name: 'mediaSource',
				type: 'options',
				options: [
					{
						name: 'Binary Data',
						value: 'binary',
						description: 'Analyze binary file(s) from incoming items (Images, Audio, PDF, Video, Text)',
					},
					{
						name: 'Media / Image URLs',
						value: 'urls',
						description: 'Analyze media from a comma-separated list of URLs (Images, Audio)',
					},
					{
						name: 'Both (Binary & URLs)',
						value: 'both',
						description: 'Combine both binary files and media URLs',
					},
				],
				default: 'binary',
				description: 'Choose where the media content comes from',
				displayOptions: {
					show: {
						operation: ['analyze'],
					},
				},
			},
			{
				displayName: 'Content Type',
				name: 'contentType',
				type: 'options',
				options: [
					{
						name: 'Auto-Detect',
						value: 'auto',
						description: 'Automatically select File, Image, Audio, or Video based on MIME type or extension',
					},
					{
						name: 'File / Document (PDF, TXT, DOCX, XLSX, etc.)',
						value: 'file',
						description: 'Package as document file part (preserves bytes and original content)',
					},
					{
						name: 'Image (JPEG, PNG, WEBP, etc.)',
						value: 'image',
						description: 'Package as image_url part',
					},
					{
						name: 'Audio (MP3, WAV, etc.)',
						value: 'audio',
						description: 'Package as input_audio part',
					},
					{
						name: 'Video (MP4, WEBM, etc.)',
						value: 'video',
						description: 'Package as video_url part',
					},
				],
				default: 'auto',
				description: 'How to package the media/document content for OpenRouter',
				displayOptions: {
					show: {
						operation: ['analyze'],
					},
				},
			},
			{
				displayName: 'Include All Binaries',
				name: 'allBinaries',
				type: 'boolean',
				default: false,
				description: 'Whether to process all binary properties present in the input item',
				displayOptions: {
					show: {
						operation: ['analyze'],
						mediaSource: ['binary', 'both'],
					},
				},
			},
			{
				displayName: 'Binary Property',
				name: 'binaryPropertyName',
				type: 'string',
				default: 'data',
				required: true,
				description: 'Name of the binary property (or comma-separated list of properties, e.g. data1, data2) containing the file(s) to process',
				displayOptions: {
					show: {
						operation: ['analyze'],
					},
					hide: {
						mediaSource: ['urls'],
						allBinaries: [true],
					},
				},
			},
			{
				displayName: 'Media / Image URLs',
				name: 'imageUrls',
				type: 'string',
				typeOptions: {
					rows: 3,
				},
				default: '',
				placeholder: 'https://example.com/image1.jpg, https://example.com/audio.mp3',
				description: 'Comma-separated list of media or image URLs. Automatically strips brackets, quotes, and extra whitespace.',
				displayOptions: {
					show: {
						operation: ['analyze'],
						mediaSource: ['urls', 'both'],
					},
				},
			},
			{
				displayName: 'URL Delivery Mode',
				name: 'urlDelivery',
				type: 'options',
				options: [
					{
						name: 'Direct URL',
						value: 'direct',
						description: 'Pass the URL directly in the payload',
					},
					{
						name: 'Download & Send as Base64',
						value: 'download',
						description: 'Download the file/media from URL first and send as Base64 data',
					},
				],
				default: 'direct',
				description: 'How to deliver media from URLs to OpenRouter',
				displayOptions: {
					show: {
						operation: ['analyze'],
						mediaSource: ['urls', 'both'],
					},
				},
			},
			{
				displayName: 'System Prompt',
				name: 'systemPrompt',
				type: 'string',
				default: '',
				description: 'Optional system prompt to guide the model\'s behavior',
				displayOptions: {
					show: {
						operation: ['message', 'analyze'],
					},
				},
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Temperature',
						name: 'temperature',
						type: 'number',
						typeOptions: {
							minValue: 0,
							maxValue: 2,
							numberPrecision: 1,
						},
						default: 0.7,
						description: 'Controls randomness: Lower values make responses more deterministic, higher values make output more creative',
					},
					{
						displayName: 'Max Tokens',
						name: 'maxTokens',
						type: 'number',
						default: 2048,
						description: 'The maximum number of tokens to generate in the completion',
					},
					{
						displayName: 'ScaleDown Entities (Extract)',
						name: 'scaledownEntities',
						type: 'string',
						default: '',
						placeholder: 'name, address, date, total_amount',
						description: 'Comma-separated list of entities to extract when using scaledown/extract model',
					},
					{
						displayName: 'Top P',
						name: 'topP',
						type: 'number',
						typeOptions: {
							minValue: 0,
							maxValue: 1,
							numberPrecision: 2,
						},
						default: 1,
						description: 'Controls diversity via nucleus sampling',
					},
					{
						displayName: 'Response Format',
						name: 'responseFormat',
						type: 'options',
						default: 'text',
						description: 'Force output format when supported by the model',
						options: [
							{ name: 'Text', value: 'text' },
							{ name: 'JSON Object', value: 'json_object' },
						],
					},
					{
						displayName: 'Reasoning Effort',
						name: 'reasoningEffort',
						type: 'options',
						default: 'default',
						description: 'Control reasoning effort for supported reasoning models (Claude, Gemini, GPT, DeepSeek, etc.)',
						options: [
							{ name: 'Default (Model Default)', value: 'default' },
							{ name: 'None', value: 'none' },
							{ name: 'Minimal', value: 'minimal' },
							{ name: 'Low', value: 'low' },
							{ name: 'Medium', value: 'medium' },
							{ name: 'High', value: 'high' },
							{ name: 'Extra High (xhigh)', value: 'xhigh' },
							{ name: 'Max', value: 'max' },
						],
					},
					{
						displayName: 'Fallback Models',
						name: 'fallbackModels',
						type: 'string',
						default: '',
						placeholder: 'google/gemini-2.5-flash, openai/gpt-4o-mini',
						description:
							'Comma- or newline-separated backup OpenRouter model IDs (e.g. openai/gpt-4o-mini) tried automatically if the primary model fails. For backup providers of the same model, use Fallback Providers instead.',
					},
					{
						displayName: 'Provider / Endpoint',
						name: 'providerEndpoint',
						type: 'options',
						allowArbitraryValues: true,
						typeOptions: {
							loadOptionsMethod: 'getProviders',
							loadOptionsDependsOn: ['model.value', 'model'],
						},
						default: '',
						description:
							'Route requests to a specific provider endpoint for this model. <a href="https://openrouter.ai/docs/guides/routing/provider-selection">Learn more</a>.',
					},
					{
						displayName: 'Fallback Providers',
						name: 'fallbackProviders',
						type: 'multiOptions',
						allowArbitraryValues: true,
						typeOptions: {
							loadOptionsMethod: 'getFallbackProviders',
							loadOptionsDependsOn: ['model.value', 'model'],
						},
						default: [],
						description:
							'Backup provider endpoints for the same model tried in order if the primary Provider / Endpoint fails or is rate-limited',
					},
					{
						displayName: 'Provider Selection Behavior',
						name: 'providerPinningMode',
						type: 'options',
						default: 'prefer_order',
						description: 'Whether the selected provider is tried first with failover or strictly locked',
						options: [
							{
								name: 'Prefer First (Soft Order + Failover)',
								value: 'prefer_order',
								description: 'Puts the chosen provider first in provider.order and allows failover if unavailable',
							},
							{
								name: 'Lock Strictly (Hard Only - No Failover Outside)',
								value: 'strict_only',
								description: 'Puts the chosen provider in provider.only so requests never route outside it',
							},
						],
					},
					{
						displayName: 'Custom Provider Order',
						name: 'customProviderOrder',
						type: 'string',
						default: '',
						placeholder: 'anthropic, google-vertex, amazon-bedrock',
						description: 'Comma- or newline-separated provider slugs to try in priority order (soft preference)',
					},
					{
						displayName: 'Restrict Providers (Only)',
						name: 'customProvidersOnly',
						type: 'string',
						default: '',
						placeholder: 'anthropic, amazon-bedrock',
						description: 'Comma- or newline-separated allowlist of provider slugs. Requests never route outside this list.',
					},
					{
						displayName: 'Ignore Providers',
						name: 'customProvidersIgnore',
						type: 'string',
						default: '',
						placeholder: 'deepinfra, together',
						description: 'Comma- or newline-separated provider slugs to exclude from routing',
					},
					{
						displayName: 'Allow Fallbacks',
						name: 'allowFallbacks',
						type: 'boolean',
						default: true,
						description:
							'Whether to allow fallback to other providers if the selected provider is unavailable or rate-limited. Set to false to pin strictly.',
					},
					{
						displayName: 'Require Parameters',
						name: 'requireParameters',
						type: 'boolean',
						default: false,
						description:
							'Whether to route only to providers that support all parameters included in the request',
					},
					{
						displayName: 'Service Tier',
						name: 'serviceTier',
						type: 'options',
						default: 'auto',
						description:
							'Select an inference service tier. Flex tier offers significant cost savings; Ultrafast prioritizes lowest-latency endpoints.',
						options: [
							{
								name: 'Auto (Default)',
								value: 'auto',
								description: 'Standard routing without forcing a service tier',
							},
							{
								name: 'Flex',
								value: 'flex',
								description:
									'Route to flex pricing endpoints (e.g. Google AI Studio Flex) for lowest costs',
							},
							{
								name: 'Priority',
								value: 'priority',
								description:
									'Route to priority endpoints for higher throughput and reduced queueing',
							},
							{
								name: 'Ultrafast',
								value: 'ultrafast',
								description:
									'Prefer ultrafast endpoints and fall back to priority, then default endpoints',
							},
						],
					},
					{
						displayName: 'Provider Sort',
						name: 'providerSort',
						type: 'options',
						default: 'default',
						description: 'How to sort providers dynamically when routing',
						options: [
							{
								name: 'Default',
								value: 'default',
								description: 'Use OpenRouter default sorting',
							},
							{
								name: 'Price (Lowest First)',
								value: 'price',
								description: 'Sort providers by lowest price first',
							},
							{
								name: 'Throughput (Fastest First)',
								value: 'throughput',
								description: 'Sort providers by highest token throughput',
							},
							{
								name: 'Latency (Lowest TTFT)',
								value: 'latency',
								description: 'Sort providers by lowest time-to-first-token',
							},
						],
					},
					{
						displayName: 'Sort Partition (With Fallback Models)',
						name: 'sortPartition',
						type: 'options',
						default: 'model',
						description: 'How endpoints are grouped when sorting across multiple fallback models',
						options: [
							{
								name: 'By Model (Try Primary First)',
								value: 'model',
								description: 'Always try all endpoints of the primary model before falling back to backup models',
							},
							{
								name: 'None (Sort Globally Across All Models)',
								value: 'none',
								description: 'Sort all endpoints across primary and fallback models together by price, throughput, or latency',
							},
						],
					},
					{
						displayName: 'Zero Data Retention (ZDR)',
						name: 'zdr',
						type: 'boolean',
						default: false,
						description: 'Whether to restrict routing strictly to OpenRouter Zero Data Retention (ZDR) endpoints',
					},
					{
						displayName: 'Data Collection Policy',
						name: 'dataCollection',
						type: 'options',
						default: 'default',
						description: 'Whether to allow or deny providers that may retain or train on data',
						options: [
							{
								name: 'Default',
								value: 'default',
								description: 'Allow according to OpenRouter account settings',
							},
							{
								name: 'Deny (No Training / Retention)',
								value: 'deny',
								description: 'Only route to providers with zero data collection policies',
							},
							{
								name: 'Allow',
								value: 'allow',
								description: 'Allow providers regardless of retention policy',
							},
						],
					},
					{
						displayName: 'Prompt Caching',
						name: 'promptCaching',
						type: 'options',
						default: 'off',
						description: 'Inject explicit cache_control breakpoints for Anthropic/Alibaba prompt caching',
						options: [
							{ name: 'Off / Implicit Only', value: 'off' },
							{ name: 'System Message Only', value: 'system' },
							{ name: 'System + Last User Message', value: 'system_and_last_user' },
						],
					},
					{
						displayName: 'Prompt Cache TTL',
						name: 'cacheTtl',
						type: 'options',
						default: 'default',
						description: 'Retention duration for explicit Anthropic cache_control breakpoints',
						options: [
							{ name: '5 Minutes (Default)', value: 'default' },
							{ name: '1 Hour (Extended)', value: '1h' },
						],
					},
					{
						displayName: 'Enable Response Caching',
						name: 'enableResponseCache',
						type: 'boolean',
						default: false,
						description:
							'Whether to send X-OpenRouter-Cache: true to cache exact-match responses at OpenRouter with zero billing on cache hits',
					},
					{
						displayName: 'Enable Web Search Plugin',
						name: 'enableWebSearch',
						type: 'boolean',
						default: false,
						description: 'Whether to attach OpenRouter Web Search plugin (id: "web") for real-time web grounding',
					},
					{
						displayName: 'Enable Response Healing Plugin',
						name: 'enableResponseHealing',
						type: 'boolean',
						default: false,
						description: 'Whether to attach OpenRouter Response Healing plugin to repair malformed JSON responses',
					},
					{
						displayName: 'PDF Parser Engine',
						name: 'pdfEngine',
						type: 'options',
						default: 'default',
						description: 'Choose the OpenRouter file-parser engine when analyzing PDF files',
						options: [
							{ name: 'Default (OpenRouter Auto)', value: 'default' },
							{ name: 'PDF Text (Free / Fast for Text PDFs)', value: 'pdf-text' },
							{ name: 'Mistral OCR (Best for Scanned / Complex PDFs)', value: 'mistral-ocr' },
							{ name: 'Native (Pass Directly to Model)', value: 'native' },
						],
					},
					{
						displayName: 'Session ID (Sticky Cache & Logs)',
						name: 'sessionId',
						type: 'string',
						default: '',
						placeholder: '={{ $json.sessionId }}',
						description:
							'Stable session ID (max 256 chars) sent as session_id and x-session-id for immediate sticky prompt caching and cross-modality log grouping',
					},
					{
						displayName: 'End-User ID',
						name: 'user',
						type: 'string',
						default: '',
						placeholder: 'user_12345',
						description: 'End-user identifier for OpenRouter usage tracking and abuse prevention',
					},
				],
			},
		],
	};

	methods = {
		listSearch: {
			async searchModels(this: ILoadOptionsFunctions, filter?: string): Promise<INodeListSearchResult> {
				const credentials = (await this.getCredentials('openRouterCommunityApi')) as OpenRouterCredentials;
				let operation = 'message';
				try {
					const curr = this.getCurrentNodeParameter('operation') as string | undefined;
					operation = curr || (this.getNodeParameter('operation', 0) as string) || 'message';
				} catch {
					try {
						operation = (this.getNodeParameter('operation', undefined) as string) || 'message';
					} catch {}
				}

				const baseUrl = normalizeOpenRouterBaseUrl(credentials?.baseUrl);
				const response = await this.helpers.request({
					method: 'GET',
					url: `${baseUrl}/models?output_modalities=text`,
					headers: {
						Authorization: `Bearer ${credentials.apiKey}`,
					},
					json: true,
				});

				let models = response.data || [];

				// For analyze operation, filter models that support multimodal inputs (image, video, audio, files)
				if (operation === 'analyze') {
					models = models.filter((m: any) => {
						const mod = m.architecture?.modality || '';
						const inMod = m.architecture?.input_modalities || [];
						return (
							mod.includes('image') ||
							mod.includes('video') ||
							mod.includes('audio') ||
							mod.includes('multimodal') ||
							inMod.includes('image') ||
							inMod.includes('video') ||
							inMod.includes('audio') ||
							inMod.includes('file')
						);
					});
				}

				let results = models.map((m: any) => ({
					name: m.id.startsWith('~') ? m.id.substring(1) : m.id,
					value: m.id,
				}));

				results.sort((a: any, b: any) => a.name.localeCompare(b.name));

				if (filter) {
					const f = filter.toLowerCase();
					results = results.filter((m: any) => m.name.toLowerCase().includes(f) || m.value.toLowerCase().includes(f));
				}

				return { results };
			},
		},
		loadOptions: {
			async getProviders(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				return loadOpenRouterModelEndpoints(this, true);
			},
			async getFallbackProviders(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				return loadOpenRouterModelEndpoints(this, false);
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const credentials = await this.getCredentials<OpenRouterCredentials>('openRouterCommunityApi');
		const baseUrl = normalizeOpenRouterBaseUrl(credentials.baseUrl);
		const operation = this.getNodeParameter('operation', 0) as string;

		const applyCommonOptions = (body: any, messages: any[], model: string, options: any) => {
			if (options.temperature !== undefined) body.temperature = options.temperature;
			if (options.maxTokens !== undefined) body.max_tokens = options.maxTokens;
			if (options.topP !== undefined) body.top_p = options.topP;
			if (options.responseFormat && options.responseFormat !== 'text') {
				body.response_format = { type: options.responseFormat };
			}
			if (options.reasoningEffort && options.reasoningEffort !== 'default') {
				body.reasoning = { effort: options.reasoningEffort };
			}

			const fallbackList = buildFallbackModelsList(model, options.fallbackModels);
			if (fallbackList) {
				body.models = fallbackList;
			}

			const routing = buildProviderRouting(options);
			if (routing.provider) body.provider = routing.provider;
			if (routing.service_tier) body.service_tier = routing.service_tier;

			const sessionId = sanitizeSessionId(options.sessionId, credentials.defaultSessionId);
			if (sessionId) {
				body.session_id = sessionId;
			}
			if (options.user && typeof options.user === 'string' && options.user.trim()) {
				body.user = options.user.trim();
			}

			const plugins: Array<Record<string, unknown>> = [];
			if (options.enableWebSearch === true) {
				plugins.push({ id: 'web' });
			}
			if (options.enableResponseHealing === true) {
				plugins.push({ id: 'response-healing' });
			}
			if (options.pdfEngine && options.pdfEngine !== 'default') {
				plugins.push({ id: 'file-parser', pdf: { engine: options.pdfEngine } });
			}
			if (plugins.length > 0) {
				body.plugins = plugins;
			}

			if (options.promptCaching === 'system' || options.promptCaching === 'system_and_last_user') {
				const marker: { type: 'ephemeral'; ttl?: string } = { type: 'ephemeral' };
				if (options.cacheTtl === '1h') marker.ttl = '1h';

				const applyMarker = (msg: any, m: { type: 'ephemeral'; ttl?: string }) => {
					if (typeof msg.content === 'string') {
						msg.content = [{ type: 'text', text: msg.content, cache_control: m }];
					} else if (Array.isArray(msg.content) && msg.content.length > 0) {
						const lastBlock = msg.content[msg.content.length - 1];
						if (lastBlock && typeof lastBlock === 'object') {
							lastBlock.cache_control = m;
						}
					}
				};

				for (const msg of messages) {
					if (msg.role === 'system') applyMarker(msg, { ...marker });
				}
				if (options.promptCaching === 'system_and_last_user') {
					for (let idx = messages.length - 1; idx >= 0; idx--) {
						if (messages[idx].role === 'user') {
							applyMarker(messages[idx], { type: 'ephemeral' });
							break;
						}
					}
				}
			}
		};

		for (let i = 0; i < items.length; i++) {
			try {
				const model = extractModelId(this.getNodeParameter('model', i));
				const options = (this.getNodeParameter('options', i, {}) as any) || {};
				const headers = buildOpenRouterHeaders(credentials, {
					defaultTitle: 'n8n OpenRouter Node',
					sessionId: options.sessionId,
					enableResponseCache: options.enableResponseCache === true,
					contentTypeJson: true,
				});

				if (operation === 'message') {
					const prompt = this.getNodeParameter('prompt', i) as string;
					const systemPrompt = this.getNodeParameter('systemPrompt', i, '') as string;

					const messages: any[] = [];
					if (typeof systemPrompt === 'string' && systemPrompt.trim().length > 0) {
						messages.push({ role: 'system', content: systemPrompt });
					}
					messages.push({ role: 'user', content: typeof prompt === 'string' ? prompt : '' });

					const body: any = {
						model,
						messages,
					};
					applyCommonOptions(body, messages, model, options);

					const response = await this.helpers.request({
						method: 'POST',
						url: `${baseUrl}/chat/completions`,
						headers,
						body,
						json: true,
					});

					returnData.push({
						json: response,
						pairedItem: { item: i },
					});
				} else if (operation === 'analyze') {
					const prompt = this.getNodeParameter('prompt', i) as string;
					const systemPrompt = this.getNodeParameter('systemPrompt', i, '') as string;
					const mediaSource = this.getNodeParameter('mediaSource', i, 'binary') as string;
					const contentType = this.getNodeParameter('contentType', i, 'auto') as 'auto' | 'file' | 'image' | 'audio' | 'video';
					const content: any[] = [{ type: 'text', text: typeof prompt === 'string' ? prompt : '' }];

					// Process Binary Data
					if (mediaSource === 'binary' || mediaSource === 'both') {
						const allBinaries = this.getNodeParameter('allBinaries', i, false) as boolean;
						const itemBinary = items[i].binary;

						if (allBinaries) {
							if (itemBinary) {
								for (const key of Object.keys(itemBinary)) {
									const binaryData = itemBinary[key];
									const binaryDataBuffer = await this.helpers.getBinaryDataBuffer(i, key);
									content.push(buildMediaContent(binaryData, binaryDataBuffer, binaryData.fileName || key, contentType));
								}
							}
						} else {
							const binaryPropertyName = this.getNodeParameter('binaryPropertyName', i, 'data') as string;
							const keys = binaryPropertyName.split(',').map((k) => k.trim()).filter(Boolean);
							for (const key of keys) {
								const binaryData = this.helpers.assertBinaryData(i, key);
								const binaryDataBuffer = await this.helpers.getBinaryDataBuffer(i, key);
								content.push(buildMediaContent(binaryData, binaryDataBuffer, binaryData.fileName || key, contentType));
							}
						}
					}

					// Process Image / Media URLs
					if (mediaSource === 'urls' || mediaSource === 'both') {
						const rawImageUrls = this.getNodeParameter('imageUrls', i, '') as any;
						const urls = extractImageUrls(rawImageUrls);
						const urlDelivery = this.getNodeParameter('urlDelivery', i, 'direct') as string;

						for (const url of urls) {
							if (urlDelivery === 'download') {
								try {
									const rawResponse: any = await this.helpers.request({
										method: 'GET',
										url,
										encoding: null,
										json: false,
										resolveWithFullResponse: true,
									});
									const isFull =
										rawResponse &&
										typeof rawResponse === 'object' &&
										!Buffer.isBuffer(rawResponse) &&
										'body' in rawResponse;
									const bodyData = isFull ? rawResponse.body : rawResponse;
									const respHeaders = isFull && rawResponse.headers ? rawResponse.headers : {};
									const headerMime = String(respHeaders['content-type'] || respHeaders['Content-Type'] || '')
										.split(';')[0]
										.trim()
										.toLowerCase();
									const buffer = Buffer.isBuffer(bodyData)
										? bodyData
										: Buffer.from(bodyData as string, 'binary');
									const urlPath = url.split('?')[0];
									const urlFilename = urlPath.split('/').pop() || 'downloaded-file';
									const urlExt = urlFilename.includes('.') ? urlFilename.split('.').pop()?.toLowerCase() : '';
									const respMime =
										headerMime && headerMime !== 'application/octet-stream'
											? headerMime
											: resolveFileMime('', urlExt || '');

									content.push(
										buildMediaContent(
											{ mimeType: respMime, fileExtension: urlExt, fileName: urlFilename },
											buffer,
											urlFilename,
											contentType,
										),
									);
								} catch (err: any) {
									throw new NodeOperationError(
										this.getNode(),
										`Failed to download media from URL "${url}": ${err.message}`,
										{ itemIndex: i },
									);
								}
							} else {
								// Direct URL delivery
								let targetType = contentType;
								if (targetType === 'auto') {
									if (/\.(mp3|wav|ogg|m4a|aac|flac|weba|opus)(\?.*)?$/i.test(url)) {
										targetType = 'audio';
									} else if (/\.(mp4|webm|mov|avi|mkv|flv|wmv)(\?.*)?$/i.test(url)) {
										targetType = 'video';
									} else if (/\.(pdf|docx|xlsx|pptx|txt|csv|md|json)(\?.*)?$/i.test(url)) {
										targetType = 'file';
									} else {
										targetType = 'image';
									}
								}

								if (targetType === 'audio') {
									try {
										const audioBuffer = await this.helpers.request({
											method: 'GET',
											url,
											encoding: null,
										});
										const ext = url.split('?')[0].split('.').pop()?.toLowerCase() || '';
										const format = resolveAudioFormat('', ext);
										content.push({
											type: 'input_audio',
											input_audio: {
												data: Buffer.from(audioBuffer).toString('base64'),
												format,
											},
										});
									} catch (err: any) {
										throw new NodeOperationError(
											this.getNode(),
											`Failed to fetch audio from URL "${url}": ${err.message}`,
											{ itemIndex: i },
										);
									}
								} else if (targetType === 'video') {
									content.push({
										type: 'video_url',
										video_url: { url },
									});
								} else if (targetType === 'file') {
									const filename = url.split('?')[0].split('/').pop() || 'document';
									content.push({
										type: 'file',
										file: {
											filename,
											file_data: url,
										},
									});
								} else {
									content.push({
										type: 'image_url',
										image_url: { url },
									});
								}
							}
						}
					}

					if (content.length <= 1) {
						throw new NodeOperationError(
							this.getNode(),
							'No valid binary files or media URLs were found to analyze. Please provide at least one media or binary file.',
							{ itemIndex: i },
						);
					}

					const messages: any[] = [];
					if (typeof systemPrompt === 'string' && systemPrompt.trim().length > 0) {
						messages.push({
							role: 'system',
							content: systemPrompt,
						});
					}
					messages.push({
						role: 'user',
						content,
					});

					const body: any = {
						model,
						messages,
					};
					applyCommonOptions(body, messages, model, options);

					if (options.scaledownEntities && typeof options.scaledownEntities === 'string') {
						const entities = parseCsvOrNewlineList(options.scaledownEntities);
						if (entities.length > 0) {
							body.provider = body.provider || {};
							body.provider.options = body.provider.options || {};
							body.provider.options.scaledown = body.provider.options.scaledown || {};
							body.provider.options.scaledown.entities = entities;
						}
					}

					const response = await this.helpers.request({
						method: 'POST',
						url: `${baseUrl}/chat/completions`,
						headers,
						body,
						json: true,
					});

					returnData.push({
						json: response,
						pairedItem: { item: i },
					});
				} else {
					throw new NodeOperationError(this.getNode(), `Unknown operation "${operation}"`, { itemIndex: i });
				}
			} catch (error: any) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: error.message },
						pairedItem: { item: i },
					});
				} else {
					throw error;
				}
			}
		}

		return [returnData];
	}
}
