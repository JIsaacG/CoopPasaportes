export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly fields?: Record<string, string>,
    public readonly headers?: Record<string, string>,
  ) {
    super(message);
  }
}

export const notFound = (what: string): ApiError => new ApiError(404, 'NOT_FOUND', `${what} no encontrado`);
export const forbidden = (message = 'No tiene permiso para esta acción'): ApiError => new ApiError(403, 'FORBIDDEN', message);
export const conflict = (code: string, message: string): ApiError => new ApiError(409, code, message);
export const unprocessable = (code: string, message: string, fields?: Record<string, string>): ApiError =>
  new ApiError(422, code, message, fields);
