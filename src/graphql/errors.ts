import { GraphQLError, type GraphQLErrorExtensions } from 'graphql';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Logger } from 'pino';
import { CODE_META, isAppError, type FieldError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';

export const requestAls = new AsyncLocalStorage<{
  requestId: string;
  operation?: string;
  log?: Logger;
}>();

export function maskError(error: unknown): GraphQLError {
  const store = requestAls.getStore();
  const requestId = store?.requestId ?? 'unknown';
  const operation = store?.operation ?? 'unknown';
  const log = store?.log ?? logger;
  const original = unwrap(error);
  if (isAppError(original)) {
    const extensions: GraphQLErrorExtensions = {
      code: original.code,
      requestId,
    };
    if (original.expose && original instanceof Error && 'fieldErrors' in original) {
      const fieldErrors = (original as { fieldErrors?: FieldError[] }).fieldErrors;
      if (fieldErrors && fieldErrors.length > 0) extensions.fieldErrors = fieldErrors;
    }
    if (original.expose && 'retryAfterSeconds' in original) {
      const retryAfterSeconds = (original as { retryAfterSeconds?: number }).retryAfterSeconds;
      if (typeof retryAfterSeconds === 'number') extensions.retryAfterSeconds = retryAfterSeconds;
    }
    if (original.expose) {
      log[original.logLevel]({ requestId, operation, code: original.code }, 'graphql request rejected');
    } else {
      log.error({ requestId, operation, code: original.code, err: original }, 'graphql request failed');
    }
    return new GraphQLError(original.clientMessage(), { extensions });
  }
  // The outer error: unwrap() would follow cause into the scalar's error and lose the variable name.
  const variable = variableProblem(error);
  if (variable) {
    log.info({ requestId, operation, code: 'VALIDATION' }, 'graphql variables rejected');
    return new GraphQLError(CODE_META.VALIDATION.defaultMessage, {
      extensions: { code: 'VALIDATION', requestId, fieldErrors: [variable], http: { status: 400 } },
    });
  }
  if (original instanceof GraphQLError) {
    const code = original.extensions.code;
    if (code === 'GRAPHQL_VALIDATION_FAILED' || code === 'BAD_REQUEST' || original.message.includes('Syntax')) {
      log.info({ requestId, operation, code: 'BAD_REQUEST' }, 'graphql request rejected');
      return new GraphQLError(CODE_META.BAD_REQUEST.defaultMessage, {
        extensions: { code: 'BAD_REQUEST', requestId },
      });
    }
    if (typeof code === 'string') {
      return new GraphQLError(original.message, {
        extensions: { ...original.extensions, requestId },
      });
    }
  }
  log.error({ requestId, operation, code: 'INTERNAL', err: original }, 'unhandled graphql error');
  return new GraphQLError(CODE_META.INTERNAL.defaultMessage, {
    extensions: { code: 'INTERNAL', requestId },
  });
}

/**
 * graphql-js rejects bad variable values (missing, null for a required type, a malformed UUID, an
 * input object missing a field) before any resolver runs, with an uncoded GraphQLError such as
 * 'Variable "$i" got invalid value {} at "i.serviceId"; Field "serviceId" ... was not provided.'
 * That is the caller's input, not a server fault. The raw message echoes the submitted value,
 * which may be an address or an email, so only the path and a fixed message are returned.
 */
function variableProblem(error: unknown): FieldError | null {
  // Matched by shape: Yoga can raise these from its own copy of graphql, so instanceof fails.
  if (!(error instanceof Error) || error.name !== 'GraphQLError') return null;
  const extensions = (error as { extensions?: { code?: unknown } }).extensions;
  if (typeof extensions?.code === 'string') return null;
  const name = /^Variable "\$([A-Za-z_][A-Za-z0-9_]*)"/.exec(error.message)?.[1];
  if (!name) return null;
  const at = / at "([A-Za-z0-9_.[\]]+)"/.exec(error.message)?.[1];
  // An input object missing a required field names the field: point at it, not the whole object.
  const missing =
    /to include required field "([A-Za-z_][A-Za-z0-9_]*)"/.exec(error.message)?.[1] ??
    /Field "([A-Za-z_][A-Za-z0-9_]*)" of required type "[^"]+" was not provided/.exec(error.message)?.[1];
  const required = missing !== undefined || /was not provided|must not be null/.test(error.message);
  return {
    path: missing ? `${at ?? name}.${missing}` : (at ?? name),
    code: required ? 'required' : 'invalid',
    message: required ? 'This field is required.' : 'This value is not valid.',
  };
}

function unwrap(error: unknown): unknown {
  if (isAppError(error)) return error;
  if (error instanceof Error && error.cause !== undefined) return unwrap(error.cause);
  return error;
}
