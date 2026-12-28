import {
	injectCacheControl,
	injectProviderRouting,
	fixEmptyToolCallArguments,
	createCachingOpenRouterFetch,
	OpenRouterCacheChatModel,
} from './OpenRouterCacheChatModel.node';

function jsonResponse(body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: { 'content-type': 'application/json' },
	});
}

describe('injectCacheControl', () => {
	const enabledConfig = { enabled: true, ttl: 'default' as const, breakpoints: 'system' as const };

	it('should not modify when disabled', () => {
		const body = {
			model: 'anthropic/claude-sonnet-4-20250514',
			messages: [{ role: 'system', content: 'You are helpful' }],
		};
		const result = injectCacheControl(body, { ...enabledConfig, enabled: false });
		expect(result.messages![0].content).toBe('You are helpful');
	});

	it('should transform system message to content blocks with cache_control', () => {
		const body = {
			model: 'anthropic/claude-sonnet-4-20250514',
			messages: [
				{ role: 'system', content: 'You are helpful' },
				{ role: 'user', content: 'Hello' },
			],
		};
		const result = injectCacheControl(body, enabledConfig);
		expect(result.messages![0].content).toEqual([
			{ type: 'text', text: 'You are helpful', cache_control: { type: 'ephemeral' } },
		]);
	});

	it('should work for Gemini models (same cache_control format)', () => {
		const body = {
			model: 'google/gemini-2.5-flash',
			messages: [
				{ role: 'system', content: 'You are a coding assistant' },
				{ role: 'user', content: 'Write code' },
			],
		};
		const result = injectCacheControl(body, enabledConfig);
		expect(result.messages![0].content).toEqual([
			{ type: 'text', text: 'You are a coding assistant', cache_control: { type: 'ephemeral' } },
		]);
	});

	it('should add ttl when set to 1h', () => {
		const body = {
			messages: [{ role: 'system', content: 'System prompt' }],
		};
		const result = injectCacheControl(body, { ...enabledConfig, ttl: '1h' });
		expect(result.messages![0].content).toEqual([
			{ type: 'text', text: 'System prompt', cache_control: { type: 'ephemeral', ttl: '1h' } },
		]);
	});

	it('should not add ttl when set to default', () => {
		const body = {
			messages: [{ role: 'system', content: 'System prompt' }],
		};
		const result = injectCacheControl(body, enabledConfig);
		const content = result.messages![0].content;
		expect(Array.isArray(content) && content[0].cache_control).toEqual({ type: 'ephemeral' });
	});

	it('should also cache last user message when breakpoints is system_and_last_user', () => {
		const body = {
			messages: [
				{ role: 'system', content: 'You are helpful' },
				{ role: 'user', content: 'First message' },
				{ role: 'assistant', content: 'Response' },
				{ role: 'user', content: 'Second message' },
			],
		};
		const result = injectCacheControl(body, { ...enabledConfig, breakpoints: 'system_and_last_user' });

		expect(result.messages![0].content).toEqual([
			{ type: 'text', text: 'You are helpful', cache_control: { type: 'ephemeral' } },
		]);
		expect(result.messages![1].content).toBe('First message');
		expect(result.messages![3].content).toEqual([
			{ type: 'text', text: 'Second message', cache_control: { type: 'ephemeral' } },
		]);
	});

	it('should not cache user message when breakpoints is system only', () => {
		const body = {
			messages: [
				{ role: 'system', content: 'You are helpful' },
				{ role: 'user', content: 'Hello' },
			],
		};
		const result = injectCacheControl(body, enabledConfig);
		expect(result.messages![1].content).toBe('Hello');
	});

	it('should handle missing messages array', () => {
		const body = { model: 'test' };
		const result = injectCacheControl(body, enabledConfig);
		expect(result).toEqual({ model: 'test' });
	});

	it('should handle body with no system message', () => {
		const body = {
			messages: [{ role: 'user', content: 'Hello' }],
		};
		const result = injectCacheControl(body, enabledConfig);
		expect(result.messages![0].content).toBe('Hello');
	});

	it('should not transform system message that is already an array', () => {
		const existingContent = [{ type: 'text', text: 'Already array' }];
		const body = {
			messages: [{ role: 'system', content: existingContent as any }],
		};
		const result = injectCacheControl(body, enabledConfig);
		expect(result.messages![0].content).toBe(existingContent);
	});

	it('should handle multiple system messages', () => {
		const body = {
			messages: [
				{ role: 'system', content: 'First system' },
				{ role: 'system', content: 'Second system' },
				{ role: 'user', content: 'Hello' },
			],
		};
		const result = injectCacheControl(body, enabledConfig);
		expect(result.messages![0].content).toEqual([
			{ type: 'text', text: 'First system', cache_control: { type: 'ephemeral' } },
		]);
		expect(result.messages![1].content).toEqual([
			{ type: 'text', text: 'Second system', cache_control: { type: 'ephemeral' } },
		]);
	});
});

describe('fixEmptyToolCallArguments', () => {
	it('should return false for non-choice responses', () => {
		expect(fixEmptyToolCallArguments({ models: ['a'] })).toBe(false);
		expect(fixEmptyToolCallArguments(null)).toBe(false);
		expect(fixEmptyToolCallArguments('string')).toBe(false);
	});

	it('should return false when no tool calls need fixing', () => {
		const json = {
			choices: [{
				message: {
					tool_calls: [{ function: { name: 'test', arguments: '{"key":"value"}' } }],
				},
			}],
		};
		expect(fixEmptyToolCallArguments(json)).toBe(false);
	});

	it('should fix empty string arguments to {}', () => {
		const json = {
			choices: [{
				message: {
					tool_calls: [{ function: { name: 'get_time', arguments: '' } }],
				},
			}],
		};
		expect(fixEmptyToolCallArguments(json)).toBe(true);
		expect(json.choices[0].message!.tool_calls![0].function!.arguments).toBe('{}');
	});

	it('should fix whitespace-only arguments to {}', () => {
		const json = {
			choices: [{
				message: {
					tool_calls: [{ function: { name: 'test', arguments: '   ' } }],
				},
			}],
		};
		expect(fixEmptyToolCallArguments(json)).toBe(true);
		expect(json.choices[0].message!.tool_calls![0].function!.arguments).toBe('{}');
	});

	it('should fix null arguments to {}', () => {
		const json = {
			choices: [{
				message: {
					tool_calls: [{ function: { name: 'test', arguments: null } }],
				},
			}],
		};
		expect(fixEmptyToolCallArguments(json)).toBe(true);
		expect(json.choices[0].message!.tool_calls![0].function!.arguments).toBe('{}');
	});

	it('should stringify plain object arguments', () => {
		const json = {
			choices: [{
				message: {
					tool_calls: [{ function: { name: 'test', arguments: { location: 'NYC' } } }],
				},
			}],
		};
		expect(fixEmptyToolCallArguments(json)).toBe(true);
		expect(json.choices[0].message!.tool_calls![0].function!.arguments).toBe('{"location":"NYC"}');
	});

	it('should fix array arguments to {}', () => {
		const json = {
			choices: [{
				message: {
					tool_calls: [{ function: { name: 'test', arguments: [1, 2] } }],
				},
			}],
		};
		expect(fixEmptyToolCallArguments(json)).toBe(true);
		expect(json.choices[0].message!.tool_calls![0].function!.arguments).toBe('{}');
	});

	it('should only fix broken tool calls in a mixed set', () => {
		const json = {
			choices: [{
				message: {
					tool_calls: [
						{ function: { name: 'weather', arguments: '{"city":"NYC"}' } },
						{ function: { name: 'time', arguments: '' } },
						{ function: { name: 'date', arguments: '{"format":"iso"}' } },
					],
				},
			}],
		};
		expect(fixEmptyToolCallArguments(json)).toBe(true);
		expect(json.choices[0].message!.tool_calls![0].function!.arguments).toBe('{"city":"NYC"}');
		expect(json.choices[0].message!.tool_calls![1].function!.arguments).toBe('{}');
		expect(json.choices[0].message!.tool_calls![2].function!.arguments).toBe('{"format":"iso"}');
	});

	it('should return false for choices without tool_calls', () => {
		const json = {
			choices: [{ message: { role: 'assistant', content: 'Hello' } }],
		};
		expect(fixEmptyToolCallArguments(json)).toBe(false);
	});
});

describe('createCachingOpenRouterFetch', () => {
	const cacheConfig = { enabled: true, ttl: 'default' as const, breakpoints: 'system' as const };

	it('should inject cache_control into request body', async () => {
		let capturedBody: string | undefined;
		const mockFetch = jest.fn(async (_input: any, init: any) => {
			capturedBody = init?.body;
			return jsonResponse({ choices: [{ message: { content: 'Hi' } }] });
		}) as unknown as typeof globalThis.fetch;

		const wrappedFetch = createCachingOpenRouterFetch(mockFetch, cacheConfig);
		await wrappedFetch('https://openrouter.ai/api/v1/chat/completions', {
			method: 'POST',
			body: JSON.stringify({
				model: 'anthropic/claude-sonnet-4-20250514',
				messages: [
					{ role: 'system', content: 'Be helpful' },
					{ role: 'user', content: 'Hi' },
				],
			}),
		});

		const parsed = JSON.parse(capturedBody!);
		expect(parsed.messages[0].content).toEqual([
			{ type: 'text', text: 'Be helpful', cache_control: { type: 'ephemeral' } },
		]);
		expect(parsed.messages[1].content).toBe('Hi');
	});

	it('should inject cache_control for Gemini models', async () => {
		let capturedBody: string | undefined;
		const mockFetch = jest.fn(async (_input: any, init: any) => {
			capturedBody = init?.body;
			return jsonResponse({ choices: [{ message: { content: 'Hi' } }] });
		}) as unknown as typeof globalThis.fetch;

		const wrappedFetch = createCachingOpenRouterFetch(mockFetch, cacheConfig);
		await wrappedFetch('https://openrouter.ai/api/v1/chat/completions', {
			method: 'POST',
			body: JSON.stringify({
				model: 'google/gemini-2.5-pro',
				messages: [
					{ role: 'system', content: 'Be helpful' },
					{ role: 'user', content: 'Hi' },
				],
			}),
		});

		const parsed = JSON.parse(capturedBody!);
		expect(parsed.messages[0].content).toEqual([
			{ type: 'text', text: 'Be helpful', cache_control: { type: 'ephemeral' } },
		]);
	});

	it('should not modify body when caching disabled', async () => {
		let capturedBody: string | undefined;
		const mockFetch = jest.fn(async (_input: any, init: any) => {
			capturedBody = init?.body;
			return jsonResponse({ id: 'ok' });
		}) as unknown as typeof globalThis.fetch;

		const disabledConfig = { ...cacheConfig, enabled: false };
		const wrappedFetch = createCachingOpenRouterFetch(mockFetch, disabledConfig);
		const originalBody = JSON.stringify({
			messages: [{ role: 'system', content: 'Test' }],
		});

		await wrappedFetch('https://openrouter.ai/api/v1/chat/completions', {
			method: 'POST',
			body: originalBody,
		});

		expect(capturedBody).toBe(originalBody);
	});

	it('should fix empty tool call arguments in response', async () => {
		const mockFetch = jest.fn(async () =>
			jsonResponse({
				choices: [{
					message: {
						tool_calls: [{ function: { name: 'test', arguments: '' } }],
					},
				}],
			}),
		) as unknown as typeof globalThis.fetch;

		const wrappedFetch = createCachingOpenRouterFetch(mockFetch, cacheConfig);
		const response = await wrappedFetch('https://openrouter.ai/api/v1/chat/completions', {
			method: 'POST',
			body: JSON.stringify({ messages: [] }),
		});

		const result = await response.json() as any;
		expect(result.choices[0].message.tool_calls[0].function.arguments).toBe('{}');
	});

	it('should pass through non-JSON responses', async () => {
		const mockFetch = jest.fn(async () =>
			new Response('plain text', {
				status: 200,
				headers: { 'content-type': 'text/plain' },
			}),
		) as unknown as typeof globalThis.fetch;

		const wrappedFetch = createCachingOpenRouterFetch(mockFetch, cacheConfig);
		const response = await wrappedFetch('https://openrouter.ai/api/v1/models', {
			method: 'GET',
		});

		expect(await response.text()).toBe('plain text');
	});

	it('should pass through JSON responses without choices', async () => {
		const body = { data: [{ id: 'model-1' }] };
		const mockFetch = jest.fn(async () => jsonResponse(body)) as unknown as typeof globalThis.fetch;

		const wrappedFetch = createCachingOpenRouterFetch(mockFetch, cacheConfig);
		const response = await wrappedFetch('https://openrouter.ai/api/v1/models');

		expect(await response.json()).toEqual(body);
	});

	it('should handle malformed request body gracefully', async () => {
		const mockFetch = jest.fn(async () =>
			jsonResponse({ id: 'ok' }),
		) as unknown as typeof globalThis.fetch;

		const wrappedFetch = createCachingOpenRouterFetch(mockFetch, cacheConfig);
		await wrappedFetch('https://openrouter.ai/api/v1/chat/completions', {
			method: 'POST',
			body: 'not-json{{{',
		});

		expect(mockFetch).toHaveBeenCalled();
	});

	it('should handle request with no body', async () => {
		const mockFetch = jest.fn(async () =>
			jsonResponse({ data: [] }),
		) as unknown as typeof globalThis.fetch;

		const wrappedFetch = createCachingOpenRouterFetch(mockFetch, cacheConfig);
		await wrappedFetch('https://openrouter.ai/api/v1/models');

		expect(mockFetch).toHaveBeenCalled();
	});

	it('should inject provider routing and service_tier into request body', async () => {
		let capturedBody: string | undefined;
		const mockFetch = jest.fn(async (_input: any, init: any) => {
			capturedBody = init?.body;
			return jsonResponse({ choices: [{ message: { content: 'Response' } }] });
		}) as unknown as typeof globalThis.fetch;

		const routingConfig = {
			endpoint: 'google-ai-studio/flex',
			allow_fallbacks: false,
			service_tier: 'flex',
		};

		const wrappedFetch = createCachingOpenRouterFetch(mockFetch, cacheConfig, routingConfig);
		await wrappedFetch('https://openrouter.ai/api/v1/chat/completions', {
			method: 'POST',
			body: JSON.stringify({
				model: 'google/gemini-2.5-flash',
				messages: [{ role: 'user', content: 'Test' }],
			}),
		});

		const parsed = JSON.parse(capturedBody!);
		expect(parsed.provider).toEqual({
			only: ['google-ai-studio/flex'],
			allow_fallbacks: false,
		});
		expect(parsed.service_tier).toBe('flex');
	});
});

describe('injectProviderRouting', () => {
	it('should return original body if no routingConfig provided', () => {
		const body = { model: 'google/gemini-2.5-flash', messages: [] };
		const result = injectProviderRouting(body);
		expect(result).toBe(body);
		expect(result.provider).toBeUndefined();
	});

	it('should pin provider.only and allow_fallbacks: false (Method 1: Strict Pinning)', () => {
		const body = { model: 'google/gemini-2.5-flash', messages: [] };
		const result = injectProviderRouting(body, {
			endpoint: 'google-ai-studio/flex',
			allow_fallbacks: false,
		});

		expect(result.provider).toEqual({
			only: ['google-ai-studio/flex'],
			allow_fallbacks: false,
		});
		expect(result.service_tier).toBeUndefined();
	});

	it('should support provider.order, allow_fallbacks, and service_tier (Method 2: Priority + Flex Tier)', () => {
		const body = { model: 'google/gemini-2.5-flash', messages: [] };
		const result = injectProviderRouting(body, {
			order: ['Google AI Studio'],
			allow_fallbacks: false,
			service_tier: 'flex',
		});

		expect(result.provider).toEqual({
			order: ['Google AI Studio'],
			allow_fallbacks: false,
		});
		expect(result.service_tier).toBe('flex');
	});

	it('should combine endpoint and custom only providers', () => {
		const body = { model: 'test', messages: [] };
		const result = injectProviderRouting(body, {
			endpoint: 'google-ai-studio/flex',
			only: ['deepinfra', 'groq'],
			ignore: ['together'],
			sort: 'price',
			data_collection: 'deny',
		});

		expect(result.provider).toEqual({
			only: ['google-ai-studio/flex', 'deepinfra', 'groq'],
			ignore: ['together'],
			sort: 'price',
			data_collection: 'deny',
		});
	});

	it('should not duplicate endpoint if already in only list', () => {
		const body = { model: 'test', messages: [] };
		const result = injectProviderRouting(body, {
			endpoint: 'google-ai-studio/flex',
			only: ['google-ai-studio/flex', 'deepinfra'],
		});

		expect((result.provider as any).only).toEqual(['google-ai-studio/flex', 'deepinfra']);
	});

	it('should ignore default/auto values without polluting body', () => {
		const body = { model: 'test', messages: [] };
		const result = injectProviderRouting(body, {
			service_tier: 'auto',
			sort: 'default',
		});

		expect(result.provider).toBeUndefined();
		expect(result.service_tier).toBeUndefined();
	});

	it('should place endpoint in provider.order when pinning_mode is prefer_order and support fallback models, sort partition, ZDR, and reasoning', () => {
		const body = { model: 'anthropic/claude-sonnet-4', messages: [] };
		const result = injectProviderRouting(body, {
			endpoint: 'anthropic',
			pinning_mode: 'prefer_order',
			allow_fallbacks: true,
			require_parameters: true,
			sort: 'throughput',
			sort_partition: 'none',
			zdr: true,
			service_tier: 'ultrafast',
			models: ['anthropic/claude-sonnet-4', 'openai/gpt-4o'],
			reasoning_effort: 'xhigh',
			session_id: 'chat-session-1',
			user: 'end-user-7',
		});

		expect(result.provider).toEqual({
			order: ['anthropic'],
			allow_fallbacks: true,
			require_parameters: true,
			sort: { by: 'throughput', partition: 'none' },
			zdr: true,
		});
		expect(result.service_tier).toBe('ultrafast');
		expect(result.models).toEqual(['anthropic/claude-sonnet-4', 'openai/gpt-4o']);
		expect(result.reasoning).toEqual({ effort: 'xhigh' });
		expect(result.session_id).toBe('chat-session-1');
		expect(result.user).toBe('end-user-7');
	});

	it('should inject X-OpenRouter-Cache and x-session-id headers via createCachingOpenRouterFetch', async () => {
		let capturedHeaders: Headers | undefined;
		const mockFetch = jest.fn(async (_input: any, init: any) => {
			capturedHeaders = new Headers(init?.headers);
			return jsonResponse({ choices: [{ message: { content: 'Cached!' } }] });
		}) as unknown as typeof globalThis.fetch;

		const wrappedFetch = createCachingOpenRouterFetch(
			mockFetch,
			{ enabled: false, ttl: 'default', breakpoints: 'system' },
			{ enable_response_cache: true, session_id: 'sess-99' },
		);

		await wrappedFetch('https://openrouter.ai/api/v1/chat/completions', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ model: 'openai/gpt-4o', messages: [{ role: 'user', content: 'Hi' }] }),
		});

		expect(capturedHeaders?.get('x-openrouter-cache')).toBe('true');
		expect(capturedHeaders?.get('x-session-id')).toBe('sess-99');
	});

	it('should declare model.value in providerEndpoint loadOptionsDependsOn, set allowArbitraryValues, and remove 32768 maxTokens cap', () => {
		const node = new OpenRouterCacheChatModel();
		const modelProp = node.description.properties.find((p) => p.name === 'model') as any;
		expect(modelProp?.allowArbitraryValues).toBe(true);

		const optionsProp = node.description.properties.find((p) => p.name === 'options') as any;
		const providerEp = optionsProp?.options?.find((o: any) => o.name === 'providerEndpoint');
		expect(providerEp?.typeOptions?.loadOptionsDependsOn).toEqual(['model.value', 'model']);
		expect(providerEp?.allowArbitraryValues).toBe(true);

		const fallbackProviders = optionsProp?.options?.find((o: any) => o.name === 'fallbackProviders');
		expect(fallbackProviders?.type).toBe('multiOptions');
		expect(fallbackProviders?.allowArbitraryValues).toBe(true);
		expect(fallbackProviders?.typeOptions?.loadOptionsDependsOn).toEqual(['model.value', 'model']);

		const maxTokensProp = optionsProp?.options?.find((o: any) => o.name === 'maxTokens');
		expect(maxTokensProp?.typeOptions?.maxValue).toBeUndefined();
	});

	it('should place primary endpoint before fallback_providers in provider.order and respect strict_only', () => {
		const soft = injectProviderRouting(
			{ model: 'deepseek/deepseek-v4.1-flash-1214', messages: [] },
			{
				endpoint: 'primalabs/mxfp4',
				fallback_providers: ['together/spot', 'morph/fp8'],
				allow_fallbacks: true,
			},
		);
		expect(soft.provider).toEqual({
			order: ['primalabs/mxfp4', 'together/spot', 'morph/fp8'],
			allow_fallbacks: true,
		});

		const strict = injectProviderRouting(
			{ model: 'deepseek/deepseek-v4.1-flash-1214', messages: [] },
			{
				endpoint: 'primalabs/mxfp4',
				fallback_providers: ['together/spot', 'morph/fp8'],
				pinning_mode: 'strict_only',
				allow_fallbacks: false,
			},
		);
		expect(strict.provider).toEqual({
			only: ['primalabs/mxfp4', 'together/spot', 'morph/fp8'],
			order: ['primalabs/mxfp4', 'together/spot', 'morph/fp8'],
			allow_fallbacks: false,
		});
	});
});

describe('OpenRouterCacheChatModel loadOptions.getProviders', () => {
	const node = new OpenRouterCacheChatModel();

	it('should return guidance item when no model is selected', async () => {
		const fakeContext: any = {
			getCredentials: jest.fn().mockResolvedValue({ apiKey: 'test-key' }),
			getNodeParameter: jest.fn().mockImplementation((name: string) => {
				if (name === 'model') return '';
				return '';
			}),
			getCurrentNodeParameter: jest.fn().mockReturnValue(''),
			helpers: {
				request: jest.fn(),
			},
		};

		const result = await node.methods.loadOptions.getProviders.call(fakeContext);
		expect(result).toHaveLength(1);
		expect(result[0].value).toBe('');
		expect(result[0].name).toContain('Select a model above first');
	});

	it('should fetch and format endpoints correctly from OpenRouter API', async () => {
		const fakeEndpoints = [
			{
				tag: 'google-ai-studio/flex',
				provider_name: 'Google AI Studio',
				pricing: { prompt: '0.00000015', completion: '0.00000125' },
				context_length: 1048576,
				uptime_last_1d: 99.98,
			},
			{
				tag: 'google-vertex/global',
				provider_name: 'Google',
				pricing: { prompt: '0.0000003', completion: '0.0000025' },
				context_length: 1048576,
				uptime_last_1d: 99.38,
			},
		];

		const fakeContext: any = {
			getCredentials: jest.fn().mockResolvedValue({ apiKey: 'test-key' }),
			getNodeParameter: jest.fn().mockReturnValue('google/gemini-2.5-flash'),
			getCurrentNodeParameter: jest.fn().mockReturnValue('google/gemini-2.5-flash'),
			helpers: {
				request: jest.fn().mockResolvedValue({
					data: { endpoints: fakeEndpoints },
				}),
			},
		};

		const result = await node.methods.loadOptions.getProviders.call(fakeContext);
		expect(fakeContext.helpers.request).toHaveBeenCalledWith(
			expect.objectContaining({
				url: 'https://openrouter.ai/api/v1/models/google/gemini-2.5-flash/endpoints',
			}),
		);

		// First item is Default / Auto
		expect(result[0].value).toBe('');
		expect(result[0].name).toContain('Default / Auto');

		// Second item is Google AI Studio (Flex)
		expect(result[1].value).toBe('google-ai-studio/flex');
		expect(result[1].name).toContain('Google AI Studio (Flex)');
		expect(result[1].name).toContain('$0.15 / $1.25 per 1M tokens');

		// Third item is Google: google-vertex/global
		expect(result[2].value).toBe('google-vertex/global');
		expect(result[2].name).toContain('Google: google-vertex/global');
	});

	it('should handle API errors gracefully', async () => {
		const fakeContext: any = {
			getCredentials: jest.fn().mockResolvedValue({ apiKey: 'test-key' }),
			getNodeParameter: jest.fn().mockReturnValue('google/gemini-2.5-flash'),
			getCurrentNodeParameter: jest.fn().mockReturnValue('google/gemini-2.5-flash'),
			helpers: {
				request: jest.fn().mockRejectedValue(new Error('Network error')),
			},
		};

		const result = await node.methods.loadOptions.getProviders.call(fakeContext);
		expect(result).toHaveLength(1);
		expect(result[0].value).toBe('');
		expect(result[0].name).toContain('OpenRouter automatic routing');
	});
});
