import {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class OpenRouterCommunityApi implements ICredentialType {
	name = 'openRouterCommunityApi';
	displayName = 'OpenRouter API';
	documentationUrl = 'https://openrouter.ai/keys';
	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description: 'The API Key to connect to OpenRouter',
		},
		{
			displayName: 'Base URL (Optional)',
			name: 'baseUrl',
			type: 'string',
			default: 'https://openrouter.ai/api/v1',
			placeholder: 'https://openrouter.ai/api/v1',
			description:
				'OpenRouter API base URL. Use https://eu.openrouter.ai/api/v1 or https://us.openrouter.ai/api/v1 for Business/Enterprise in-region routing.',
		},
		{
			displayName: 'Site URL (Optional)',
			name: 'siteUrl',
			type: 'string',
			default: '',
			description: 'A URL to your site, for OpenRouter rankings',
		},
		{
			displayName: 'Site Name (Optional)',
			name: 'appName',
			type: 'string',
			default: '',
			description: 'A name for your site, for OpenRouter rankings',
		},
		{
			displayName: 'Default Session ID (Optional)',
			name: 'defaultSessionId',
			type: 'string',
			default: '',
			description:
				'Optional default x-session-id for sticky prompt caching and cross-modality session grouping (max 256 chars)',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '={{"Bearer " + $credentials.apiKey}}',
				'HTTP-Referer': '={{$credentials.siteUrl || "https://n8n.io"}}',
				'X-Title': '={{$credentials.appName || "n8n OpenRouter Community"}}',
				'X-OpenRouter-Title': '={{$credentials.appName || "n8n OpenRouter Community"}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{($credentials.baseUrl || "https://openrouter.ai/api/v1").replace(/\\/+$/, "")}}',
			url: '/auth/key',
			headers: {
				Authorization: '={{"Bearer " + $credentials.apiKey}}',
			},
		},
	};
}
