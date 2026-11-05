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
	const provider: Record<string, unknown> = {};
	const onlyList: string[] = [];

	if (options.providerEndpoint && typeof options.providerEndpoint === 'string' && options.providerEndpoint.trim()) {
		onlyList.push(options.providerEndpoint.trim());
	}
	if (options.customProvidersOnly && typeof options.customProvidersOnly === 'string') {
		const customOnly = options.customProvidersOnly.split(',').map((s: string) => s.trim()).filter(Boolean);
		for (const o of customOnly) {
			if (!onlyList.includes(o)) onlyList.push(o);
		}
	}
	if (onlyList.length > 0) {
		provider.only = onlyList;
	}

	if (options.customProviderOrder && typeof options.customProviderOrder === 'string') {
		const order = options.customProviderOrder.split(',').map((s: string) => s.trim()).filter(Boolean);
		if (order.length > 0) provider.order = order;
	}

	if (options.customProvidersIgnore && typeof options.customProvidersIgnore === 'string') {
		const ignore = options.customProvidersIgnore.split(',').map((s: string) => s.trim()).filter(Boolean);
		if (ignore.length > 0) provider.ignore = ignore;
	}

	// Only inject allow_fallbacks when explicitly false (strict pinning).
	// Default true matches OpenRouter's own default — no need to pollute every request.
	if (options.allowFallbacks === false) {
		provider.allow_fallbacks = false;
	}

	if (options.providerSort && options.providerSort !== 'default') {
		provider.sort = options.providerSort;
	}

	if (options.dataCollection && options.dataCollection !== 'default') {
		provider.data_collection = options.dataCollection;
	}

	const result: { provider?: Record<string, unknown>; service_tier?: string } = {};
	if (Object.keys(provider).length > 0) {
		result.provider = provider;
	}
	if (options.serviceTier && options.serviceTier !== 'auto') {
		result.service_tier = options.serviceTier;
	}
	return result;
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
						displayName: 'Provider / Endpoint',
						name: 'providerEndpoint',
						type: 'options',
						typeOptions: {
							loadOptionsMethod: 'getProviders',
							loadOptionsDependsOn: ['model'],
						},
						default: '',
						description:
							'Route requests to a specific provider endpoint for this model. <a href="https://openrouter.ai/docs/features/provider-routing">Learn more</a>.',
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
						displayName: 'Service Tier',
						name: 'serviceTier',
						type: 'options',
						default: 'auto',
						description:
							'Select an inference service tier. Flex tier offers significant cost savings.',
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
								name: 'Deny (Zero Data Retention)',
								value: 'deny',
								description: 'Only route to providers with zero data retention policies',
							},
							{
								name: 'Allow',
								value: 'allow',
								description: 'Allow providers regardless of retention policy',
							},
						],
					},
				],
			},
		],
	};

	methods = {
		listSearch: {
			async searchModels(this: ILoadOptionsFunctions, filter?: string): Promise<INodeListSearchResult> {
				const credentials = await this.getCredentials('openRouterCommunityApi');
				const operation = this.getNodeParameter('operation', undefined) as string;

				const response = await this.helpers.request({
					method: 'GET',
					url: 'https://openrouter.ai/api/v1/models?output_modalities=text',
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
				const credentials = (await this.getCredentials('openRouterCommunityApi')) as {
					apiKey: string;
					siteUrl?: string;
					appName?: string;
				};

				let model = '';
				try {
					const modelParam = this.getNodeParameter('model', 0) as any;
					if (typeof modelParam === 'object' && modelParam !== null && 'value' in modelParam) {
						model = (modelParam.value || '').toString().trim();
					} else if (typeof modelParam === 'string') {
						model = modelParam.trim();
					}
				} catch {
					try {
						const modelParam = this.getCurrentNodeParameter('model') as any;
						if (typeof modelParam === 'object' && modelParam !== null && 'value' in modelParam) {
							model = (modelParam.value || '').toString().trim();
						} else if (typeof modelParam === 'string') {
							model = modelParam.trim();
						}
					} catch {}
				}

				if (!model) {
					return [
						{
							name: 'Default / Auto (Select a model above first)',
							value: '',
							description: 'OpenRouter will route requests automatically',
						},
					];
				}

				const cleanModel = model.startsWith('~') ? model.substring(1) : model;
				const url = `https://openrouter.ai/api/v1/models/${cleanModel}/endpoints`;

				try {
					const headers: Record<string, string> = {
						'HTTP-Referer': credentials?.siteUrl || 'https://n8n.io',
						'X-Title': credentials?.appName || 'n8n OpenRouter Node',
					};
					if (credentials?.apiKey) {
						headers.Authorization = `Bearer ${credentials.apiKey}`;
					}

					const response = await this.helpers.request({
						method: 'GET',
						url,
						headers,
						json: true,
					});

					const endpoints = response?.data?.endpoints || [];
					if (!Array.isArray(endpoints) || endpoints.length === 0) {
						return [
							{
								name: 'Default / Auto (OpenRouter automatic routing)',
								value: '',
								description:
									'OpenRouter routes automatically to the best provider for this model',
							},
						];
					}

					const options: INodePropertyOptions[] = [
						{
							name: 'Default / Auto (OpenRouter automatic routing)',
							value: '',
							description: 'Allow OpenRouter to select the best provider automatically',
						},
					];

					for (const ep of endpoints) {
						const tag = ep.tag || '';
						if (!tag) continue;
						const providerName = ep.provider_name || 'Unknown Provider';
						const quant =
							ep.quantization && ep.quantization !== 'unknown' ? ` [${ep.quantization}]` : '';

						const promptPerM = ep.pricing?.prompt
							? (parseFloat(ep.pricing.prompt) * 1_000_000).toFixed(2)
							: '';
						const compPerM = ep.pricing?.completion
							? (parseFloat(ep.pricing.completion) * 1_000_000).toFixed(2)
							: '';
						const pricingStr =
							promptPerM && compPerM ? ` ($${promptPerM} / $${compPerM} per 1M tokens)` : '';

						let label = `${providerName}: ${tag}${quant}${pricingStr}`;
						if (tag.includes('/flex') && !label.includes('Flex')) {
							label = `${providerName} (Flex): ${tag}${quant}${pricingStr}`;
						} else if (tag.includes('/priority') && !label.includes('Priority')) {
							label = `${providerName} (Priority): ${tag}${quant}${pricingStr}`;
						}

						const uptime =
							ep.uptime_last_1d !== null && ep.uptime_last_1d !== undefined
								? ` | 24h Uptime: ${Number(ep.uptime_last_1d).toFixed(1)}%`
								: '';
						const contextLen = ep.context_length
							? ` | Context: ${ep.context_length.toLocaleString()}`
							: '';

						options.push({
							name: label,
							value: tag,
							description: `Provider: ${providerName} | Tag: ${tag}${contextLen}${uptime}`,
						});
					}

					return options;
				} catch (error) {
					return [
						{
							name: 'Default / Auto (OpenRouter automatic routing)',
							value: '',
							description: 'OpenRouter will route requests automatically',
						},
					];
				}
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const credentials = await this.getCredentials<{ apiKey: string, siteUrl?: string, appName?: string }>('openRouterCommunityApi');
		const operation = this.getNodeParameter('operation', 0) as string;

		const defaultHeaders = {
			'Authorization': `Bearer ${credentials.apiKey}`,
			'HTTP-Referer': credentials.siteUrl || 'https://n8n.io',
			'X-Title': credentials.appName || 'n8n OpenRouter Node',
		};

		for (let i = 0; i < items.length; i++) {
			try {
				let model = this.getNodeParameter('model', i) as any;
				if (model && typeof model === 'object' && model.value) {
					model = model.value;
				}
				model = model as string;
				const options = (this.getNodeParameter('options', i, {}) as any) || {};

				if (operation === 'message') {
					const prompt = this.getNodeParameter('prompt', i) as string;
					const systemPrompt = this.getNodeParameter('systemPrompt', i, '') as string;
					
					const messages: any[] = [];
					if (typeof systemPrompt === 'string' && systemPrompt.trim().length > 0) {
						messages.push({ role: 'system', content: systemPrompt });
					}
					messages.push({ role: 'user', content: prompt });

					const body: any = {
						model,
						messages,
					};
					if (options.temperature !== undefined) body.temperature = options.temperature;
					if (options.maxTokens !== undefined) body.max_tokens = options.maxTokens;
					if (options.topP !== undefined) body.top_p = options.topP;

					const routing = buildProviderRouting(options);
					if (routing.provider) body.provider = routing.provider;
					if (routing.service_tier) body.service_tier = routing.service_tier;

					const response = await this.helpers.request({
						method: 'POST',
						url: 'https://openrouter.ai/api/v1/chat/completions',
						headers: { ...defaultHeaders, 'Content-Type': 'application/json' },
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
					const content: any[] = [{ type: 'text', text: prompt }];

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
									// helpers.request with encoding:null returns a Buffer in modern n8n.
									// Avoid resolveWithFullResponse (not guaranteed by n8n's wrapper).
									const rawResponse = await this.helpers.request({
										method: 'GET',
										url,
										encoding: null,
										json: false,
									});
									// Safely convert to Buffer regardless of what n8n returns
									const buffer = Buffer.isBuffer(rawResponse)
										? rawResponse
										: Buffer.from(rawResponse as string, 'binary');
									// Detect MIME from URL extension (no headers available without full response)
									const urlPath = url.split('?')[0];
									const urlFilename = urlPath.split('/').pop() || 'downloaded-file';
									const urlExt = urlFilename.includes('.') ? urlFilename.split('.').pop()?.toLowerCase() : '';
									const respMime = resolveFileMime('', urlExt || '');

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
									if (/\.(mp3|wav|ogg|m4a|aac|flac|weba)(\?.*)?$/i.test(url)) {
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
										const format = /\.wav(\?.*)?$/i.test(url) ? 'wav' : 'mp3';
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
					if (options.temperature !== undefined) body.temperature = options.temperature;
					if (options.maxTokens !== undefined) body.max_tokens = options.maxTokens;
					if (options.topP !== undefined) body.top_p = options.topP;

					const routing = buildProviderRouting(options);
					if (routing.provider) body.provider = routing.provider;
					if (routing.service_tier) body.service_tier = routing.service_tier;

					if (options.scaledownEntities && typeof options.scaledownEntities === 'string') {
						const entities = options.scaledownEntities.split(',').map((s: string) => s.trim()).filter(Boolean);
						if (entities.length > 0) {
							body.provider = body.provider || {};
							body.provider.options = body.provider.options || {};
							body.provider.options.scaledown = body.provider.options.scaledown || {};
							body.provider.options.scaledown.entities = entities;
						}
					}

					const response = await this.helpers.request({
						method: 'POST',
						url: 'https://openrouter.ai/api/v1/chat/completions',
						headers: { ...defaultHeaders, 'Content-Type': 'application/json' },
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
