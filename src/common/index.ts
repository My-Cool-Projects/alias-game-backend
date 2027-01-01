// Functions, types and constants shared across feature modules.
// Plain code only: no Nest modules or providers here.
export * from './constants/locales.js';
export * from './database/foreign-key-violation.js';
export * from './database/sql.js';
export * from './database/unique-violation.js';
export * from './dto/error-response.dto.js';
export * from './enums/error-code.enum.js';
export * from './enums/validation-error-code.enum.js';
export * from './http/api-exception.filter.js';
export * from './http/cookies.js';
export * from './http/error-body.js';
export * from './http/openapi.js';
export * from './http/too-many-requests.exception.js';
export * from './utils/mask-email.js';
export * from './utils/normalize.js';
export * from './utils/shared-runs.js';
export * from './utils/shuffle.js';
export * from './utils/token.js';
export * from './validation/int-in-range.decorator.js';
export * from './validation/length-code.js';
export * from './validation/matches-property.decorator.js';
export * from './validation/transforms.js';
export * from './validation/validation-exception.factory.js';

export type * from './types/http.types.js';
export type * from './types/locale.types.js';
export type * from './types/token.types.js';
export type * from './types/validation.types.js';
