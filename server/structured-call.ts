import { z } from 'zod';
import type { LearningAgentProvider, LearningTool } from './learning-provider.js';

/** `schema` validates the reply. `sent`, when given, is the stricter schema the model must follow, so one bad entry need not discard a whole batch. */
export interface StructuredRun<T> {
  instructions: () => Promise<string>;
  input: unknown[];
  schema: z.ZodType<T>;
  sent?: z.ZodType;
  tools?: LearningTool[];
  executeTool?: (name: string, args: unknown) => Promise<unknown>;
}

/** Tuples become fixed-length arrays: Claude Code and OpenAI strict schemas reject `prefixItems`, and zod still checks the exact shape on the reply. */
function withoutTuples(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutTuples);
  if (!value || typeof value !== 'object') return value;
  const { prefixItems, ...rest } = value as Record<string, unknown>;
  const node = Object.fromEntries(Object.entries(rest).map(([key, child]) => [key, withoutTuples(child)]));
  if (!Array.isArray(prefixItems)) return node;
  const kinds = [...new Map(prefixItems.map(item => [JSON.stringify(withoutTuples(item)), withoutTuples(item)])).values()];
  return { ...node, items: kinds.length === 1 ? kinds[0] : { anyOf: kinds }, minItems: prefixItems.length, maxItems: prefixItems.length };
}

export const jsonSchema = (schema: z.ZodType) => withoutTuples(z.toJSONSchema(schema)) as Record<string, unknown>;

export const imagePart = (dataUrl: string) => ({ type: 'input_image', image_url: dataUrl, detail: 'high' });

export const bufferDataUrl = (image: { mimeType: string; data: Buffer }) => `data:${image.mimeType};base64,${image.data.toString('base64')}`;

export const structuredInput = (payload: unknown, images: string[] = []): unknown[] =>
  [{ role: 'user', content: [{ type: 'input_text', text: JSON.stringify(payload) }, ...images.map(imagePart)] }];

export async function structuredRun<T>(provider: LearningAgentProvider, request: StructuredRun<T>): Promise<T> {
  const executeTool = request.executeTool ?? (async () => ({ error: 'No tools are available for this request.' }));
  const result = await provider.run({ instructions: await request.instructions(), input: request.input, tools: request.tools ?? [], ephemeral: true,
    outputSchema: jsonSchema(request.sent ?? request.schema), refreshInstructions: request.instructions, executeTool: (name, args) => executeTool(name, args) });
  return request.schema.parse(JSON.parse(result.text));
}

export async function structuredGenerate<T>(provider: LearningAgentProvider, instructions: string, payload: unknown, schema: z.ZodType<T>, sent: z.ZodType = schema): Promise<T> {
  return schema.parse(await provider.generate<unknown>(instructions, payload, jsonSchema(sent)));
}
