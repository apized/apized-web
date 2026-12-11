import { generate } from './generate.js';
import { validateContract } from './validate.js';

export { ContractValidationError, UnsupportedContractVersionError } from './errors.js';
export type { ContractErrorCode } from './errors.js';
export {
  ARRAY_ITEM_TYPES,
  FIELD_TYPES,
  HTTP_METHODS,
  OPERATION_KINDS,
  OPERATION_METHODS,
  RELATION_KINDS,
  SEARCH_OPERATORS,
  type ArrayItemType,
  type FieldType,
  type NormalizedContract,
  type NormalizedErrors,
  type NormalizedField,
  type NormalizedFederation,
  type NormalizedModel,
  type NormalizedOperation,
  type NormalizedQuery,
  type NormalizedRelation,
  type OperationKind,
  type RelationKind,
} from './contract.js';
export { SUPPORTED_CONTRACT_MAJOR, validateContract } from './validate.js';
export { generate } from './generate.js';
export {
  OpenApiAdapterError,
  YAML_CONVERSION_HINT,
  adaptOpenApi,
  adaptOpenApiDocument,
  generateSourceFromOpenApi,
  openApiToContract,
  parseOpenApiText,
  type AdapterNote,
  type ContractArtifact,
  type OpenApiAdaptation,
  type OpenApiParseOptions,
  type OpenApiYamlParser,
  type SkippedRoute,
} from './openapi.js';

/**
 * Validates a contract artifact and generates TypeScript source from it in one step.
 *
 * Throws a `ContractValidationError` (or its `UnsupportedContractVersionError` subclass) when the
 * artifact cannot be generated from. Call `validateContract` and `generate` separately when the
 * caller wants the normalized contract for other purposes.
 */
export function generateSource(input: unknown): string {
  return generate(validateContract(input));
}
