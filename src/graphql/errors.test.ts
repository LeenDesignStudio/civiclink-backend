import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { GraphQLError } from 'graphql';
import { UnauthenticatedError } from '../lib/errors.js';
import { createLogger } from '../lib/logger.js';
import { maskError, requestAls } from './errors.js';

function capture(): { lines: string[]; log: ReturnType<typeof createLogger> } {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      if (typeof chunk === 'string') lines.push(chunk);
      else if (Buffer.isBuffer(chunk)) lines.push(chunk.toString());
      else lines.push('');
      cb();
    },
  });
  return { lines, log: createLogger({ destination: stream, level: 'info' }) };
}

describe('maskError', () => {
  it('hides unknown errors and keeps the request id', () => {
    const masked = requestAls.run({ requestId: 'req-12345678' }, () => maskError(new Error('sql exploded')));
    expect(masked.message).not.toContain('sql exploded');
    expect(masked.extensions.code).toBe('INTERNAL');
    expect(masked.extensions.requestId).toBe('req-12345678');
    expect(JSON.stringify(masked)).not.toContain('stack');
  });

  it('logs an expected client error with code, operation and requestId and no stack', () => {
    const { lines, log } = capture();
    requestAls.run({ requestId: 'req-expected', operation: 'me', log }, () => {
      maskError(new UnauthenticatedError());
    });
    const body = lines.join('');
    expect(body).toContain('"level":30');
    expect(body).toContain('"code":"UNAUTHENTICATED"');
    expect(body).toContain('"operation":"me"');
    expect(body).toContain('"requestId":"req-expected"');
    expect(body).not.toContain('stack');
    expect(body).not.toContain('Please sign in');
  });

  it('logs an unknown error at error level with a stack', () => {
    const { lines, log } = capture();
    const masked = requestAls.run({ requestId: 'req-unknown', operation: 'health', log }, () =>
      maskError(new Error('sql exploded')),
    );
    const body = lines.join('');
    expect(masked.extensions.code).toBe('INTERNAL');
    expect(body).toContain('"level":50');
    expect(body).toContain('"code":"INTERNAL"');
    expect(body).toContain('"operation":"health"');
    expect(body).toContain('stack');
    expect(masked.message).not.toContain('sql exploded');
  });

  it('rewrites a GraphQL validation error to BAD_REQUEST', () => {
    const masked = requestAls.run({ requestId: 'req-validate' }, () =>
      maskError(new GraphQLError('Cannot query field "nope" on type "Query". Did you mean "health"?', {
        extensions: { code: 'GRAPHQL_VALIDATION_FAILED' },
      })),
    );
    expect(masked.extensions.code).toBe('BAD_REQUEST');
    expect(masked.message).not.toContain('Did you mean');
    expect(JSON.stringify(masked)).not.toContain('stack');
  });

  it('logs a syntax error as BAD_REQUEST without a stack', () => {
    const { lines, log } = capture();
    requestAls.run({ requestId: 'req-syntax', operation: 'unknown', log }, () => {
      maskError(new GraphQLError('Syntax Error: Document contains more than 2000 tokens.'));
    });
    const body = lines.join('');
    expect(body).toContain('"level":30');
    expect(body).toContain('"code":"BAD_REQUEST"');
    expect(body).not.toContain('stack');
  });

  it('turns a rejected variable into VALIDATION with the field path and without the submitted value', () => {
    const { lines, log } = capture();
    const mask = (message: string, cause?: Error) =>
      requestAls.run({ requestId: 'req-vars', operation: 'saveService', log }, () =>
        maskError(new GraphQLError(message, cause ? { originalError: cause } : {})),
      );
    const cases: [string, Error | undefined, { path: string; code: string }][] = [
      ['Variable "$id" of required type "UUID!" was not provided.', undefined, { path: 'id', code: 'required' }],
      ['Variable "$id" of non-null type "UUID!" must not be null.', undefined, { path: 'id', code: 'required' }],
      [
        'Variable "$id" got invalid value "12 Main St"; Expected value of type "UUID", but encountered error "Invalid UUID"; found: "12 Main St".',
        new Error('Invalid UUID'),
        { path: 'id', code: 'invalid' },
      ],
      [
        'Variable "$input" got invalid value {}; Expected value of type "SavedServiceInput" to include required field "serviceId", found: {}.',
        undefined,
        { path: 'input.serviceId', code: 'required' },
      ],
      [
        'Variable "$input" got invalid value {} at "input.address"; Field "zip" of required type "String!" was not provided.',
        undefined,
        { path: 'input.address.zip', code: 'required' },
      ],
    ];
    for (const [message, cause, expected] of cases) {
      const masked = mask(message, cause);
      expect(masked.message).toBe('Some fields need attention.');
      expect(masked.extensions).toMatchObject({ code: 'VALIDATION', requestId: 'req-vars', http: { status: 400 } });
      expect(masked.extensions.fieldErrors).toEqual([expect.objectContaining(expected)]);
      expect(JSON.stringify(masked)).not.toContain('Main St');
    }
    const logged = lines.join('');
    expect(logged).toContain('"code":"VALIDATION"');
    expect(logged).not.toContain('Main St');
  });

  it('still hides an uncoded GraphQL error that is not about a variable', () => {
    const masked = requestAls.run({ requestId: 'req-other' }, () => maskError(new GraphQLError('resolver blew up')));
    expect(masked.extensions.code).toBe('INTERNAL');
    expect(masked.message).not.toContain('blew up');
  });
});

