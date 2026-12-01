import { useState } from "react";
import { api } from "../api.ts";
import type { User } from "../types.ts";

export function Login({ onLogin }: { onLogin: (user: User) => void }) {
    const [username, setUsername] = useState("");
    const [password, setPassword] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    const submit = async (event: React.FormEvent) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        try {
            onLogin(await api.post<User>("/auth/login", { username, password }));
        } catch (failure) {
            setError((failure as Error).message);
            setBusy(false);
        }
    };

    return (
        <div className="entrar">
            <form onSubmit={submit}>
                <img className="icono" src="/icon-512.png" alt="" />
                <div>
                    <h1>Bitácora</h1>
                    <p className="suave">Incidencias de lavandería institucional</p>
                </div>
                <div className="grupo">
                    <label>
                        <span>Usuario</span>
                        <input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" autoCapitalize="none" autoCorrect="off" enterKeyHint="next" autoFocus required />
                    </label>
                    <label>
                        <span>Contraseña</span>
                        <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" enterKeyHint="go" required />
                    </label>
                </div>
                {error && <p className="aviso rojo" role="alert">{error}</p>}
                <button className="boton principal ancho" disabled={busy}>{busy ? "Entrando…" : "Entrar"}</button>
            </form>
        </div>
    );
}
