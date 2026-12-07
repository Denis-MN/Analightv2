// OpenAPI 3.1 from the route contracts (doc 06 section 1). The typed web
// client is generated from this in P0-12.
import { z } from 'zod';
import { API_PREFIX, HEADERS, IDEMPOTENCY_KEY_PATTERN } from './http.js';
import { ProblemSchema } from './problem.js';
import { pathParams, type RouteContract } from './routes.js';

type JsonObject = Record<string, unknown>;

const schemaOf = (schema: z.ZodType, io: 'input' | 'output'): JsonObject => {
  const json: JsonObject = { ...z.toJSONSchema(schema, { io, unrepresentable: 'any' }) };
  delete json['$schema'];
  return json;
};

export function buildOpenApi(
  routes: readonly RouteContract[],
  info: { title: string; version: string },
): JsonObject {
  const paths: Record<string, Record<string, JsonObject>> = {};
  for (const route of routes) {
    const path = API_PREFIX + route.path.replace(/:([A-Za-z0-9]+)/g, '{$1}');
    const parameters: JsonObject[] = pathParams(route.path).map((name) => ({
      name,
      in: 'path',
      required: true,
      schema: { type: 'string', format: 'uuid' },
    }));
    if (route.query) {
      const json = schemaOf(route.query, 'input');
      const props = (json['properties'] ?? {}) as Record<string, JsonObject>;
      const required = new Set((json['required'] ?? []) as string[]);
      for (const [name, schema] of Object.entries(props)) {
        parameters.push({ name, in: 'query', required: required.has(name), schema });
      }
    }
    if (route.idempotent) {
      parameters.push({
        name: 'Idempotency-Key',
        in: 'header',
        required: true,
        schema: { type: 'string', pattern: IDEMPOTENCY_KEY_PATTERN.source },
      });
    }
    if (route.method !== 'GET') {
      parameters.push({
        name: 'X-CSRF-Token',
        in: 'header',
        required: true,
        schema: { type: 'string' },
      });
    }
    const status = String(route.status ?? 200);
    const operation: JsonObject = {
      operationId: route.id,
      summary: route.summary,
      'x-labflow-access': route.access,
      parameters,
      responses: {
        [status]:
          status === '204'
            ? { description: 'Done' }
            : {
                description: 'Success',
                content: { 'application/json': { schema: schemaOf(route.response, 'output') } },
              },
        default: {
          description: `Error. The ${HEADERS.requestId} header matches requestId.`,
          content: { 'application/problem+json': { schema: schemaOf(ProblemSchema, 'output') } },
        },
      },
    };
    if (route.body) {
      operation['requestBody'] = {
        required: true,
        content: { 'application/json': { schema: schemaOf(route.body, 'input') } },
      };
    }
    (paths[path] ??= {})[route.method.toLowerCase()] = operation;
  }
  return { openapi: '3.1.0', info, paths };
}
