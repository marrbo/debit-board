export interface ValidationIssue {
  path: string[];
  message: string;
}

export interface ValidationFailure {
  success: false;
  error: {
    issues: ValidationIssue[];
    flatten: () => {
      formErrors: string[];
      fieldErrors: Record<string, string[]>;
    };
  };
}

export interface ValidationSuccess<T> {
  success: true;
  data: T;
}

export type ValidationResult<T> = ValidationFailure | ValidationSuccess<T>;

export interface ValidationSchema<T> {
  safeParse(input: unknown): ValidationResult<T>;
  parse(input: unknown): T;
}

export interface StringRuleOptions {
  required?: boolean;
  minLength?: number;
  maxLength?: number;
  trim?: boolean;
  message: string;
}

export interface NumberRuleOptions {
  required?: boolean;
  integer?: boolean;
  min?: number;
  max?: number;
  message: string;
}

export function isValidationFailure<T>(
  result: ValidationResult<T>,
): result is ValidationFailure {
  return result.success === false;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validationFailure(
  issues: ValidationIssue[],
): ValidationFailure {
  return {
    success: false,
    error: {
      issues,
      flatten: () => ({
        formErrors: issues
          .filter((issue) => issue.path.length === 0)
          .map((issue) => issue.message),
        fieldErrors: issues.reduce<Record<string, string[]>>((errors, issue) => {
          const key = issue.path.join(".");
          if (key) (errors[key] ??= []).push(issue.message);
          return errors;
        }, {}),
      }),
    },
  };
}

export function readString(
  value: unknown,
  path: string[],
  issues: ValidationIssue[],
  options: StringRuleOptions,
): string | undefined {
  if (value === undefined && !options.required) return undefined;
  if (typeof value !== "string") {
    issues.push({ path, message: options.message });
    return undefined;
  }

  const parsed = options.trim ? value.trim() : value;
  if (
    parsed.length < (options.minLength ?? 0) ||
    parsed.length > (options.maxLength ?? Number.POSITIVE_INFINITY)
  ) {
    issues.push({ path, message: options.message });
    return undefined;
  }
  return parsed;
}

export function readNumber(
  value: unknown,
  path: string[],
  issues: ValidationIssue[],
  options: NumberRuleOptions,
): number | undefined {
  if (value === undefined && !options.required) return undefined;
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    (options.integer && !Number.isInteger(value)) ||
    (options.min !== undefined && value < options.min) ||
    (options.max !== undefined && value > options.max)
  ) {
    issues.push({ path, message: options.message });
    return undefined;
  }
  return value;
}

export function readEnum<const Values extends readonly string[]>(
  value: unknown,
  values: Values,
  path: string[],
  issues: ValidationIssue[],
  message: string,
  required = false,
): Values[number] | undefined {
  if (value === undefined && !required) return undefined;
  const match = values.find((candidate) => candidate === value);
  if (match !== undefined) return match;
  issues.push({ path, message });
  return undefined;
}

export function createValidationSchema<T>(
  validate: (input: unknown) => ValidationResult<T>,
): ValidationSchema<T> {
  return {
    safeParse: validate,
    parse(input) {
      const result = validate(input);
      if (isValidationFailure(result)) {
        throw new Error(
          result.error.issues
            .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
            .join("; "),
        );
      }
      return result.data;
    },
  };
}
