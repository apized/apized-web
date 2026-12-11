/**
 * Typed errors raised while validating an Apized contract artifact.
 *
 * Every error carries the JSON path of the offending property and a message written for the person
 * who has to fix the contract, not for the person reading a stack trace.
 */

export type ContractErrorCode =
  /** The value is not an object at all. */
  | 'missing-contract'
  /** `contractVersion` is absent, unparseable, or a different major than this generator implements. */
  | 'unsupported-version'
  /** A required property or structure is absent. */
  | 'missing'
  /** A property is present but is not the shape the contract version defines. */
  | 'malformed'
  /** Two individually valid properties contradict each other. */
  | 'inconsistent';

export class ContractValidationError extends Error {
  constructor(
    readonly code: ContractErrorCode,
    readonly path: string,
    readonly detail: string,
  ) {
    super(`Invalid Apized contract at ${path}: ${detail}`);
    this.name = 'ContractValidationError';
  }
}

export class UnsupportedContractVersionError extends ContractValidationError {
  constructor(
    readonly contractVersion: string,
    readonly supportedMajor: number,
    detail: string,
  ) {
    super('unsupported-version', 'contractVersion', detail);
    this.name = 'UnsupportedContractVersionError';
  }
}
