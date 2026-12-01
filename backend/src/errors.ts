export class HttpError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

export const notFound = (what = "Registro") => new HttpError(404, `${what} no encontrado`);
export const badRequest = (message: string) => new HttpError(400, message);
