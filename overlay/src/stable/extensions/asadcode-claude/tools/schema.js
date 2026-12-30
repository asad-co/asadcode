// @ts-check
'use strict';

/**
 * Describes a tool. A property whose description starts with "?" is optional.
 * @param {string} name @param {string} description @param {Record<string, [string | string[], string]>} [properties] type (or the allowed values) and description
 * @param {boolean} [readOnly]
 */
function tool(name, description, properties = {}, readOnly = false) {
	const entries = Object.entries(properties);
	return {
		name,
		description,
		inputSchema: {
			type: 'object',
			properties: Object.fromEntries(entries.map(([key, [type, text]]) => [key, {
				...(Array.isArray(type) ? { type: 'string', enum: type }
					: type === 'strings' ? { type: 'array', items: { type: 'string' } } : { type }),
				description: text.replace(/^\?/, '')
			}])),
			required: entries.filter(([, [, text]]) => !text.startsWith('?')).map(([key]) => key),
			additionalProperties: false
		},
		annotations: { readOnlyHint: readOnly }
	};
}

module.exports = { tool };
