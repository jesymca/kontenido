"use client";

import { useState, Suspense } from "react";
import Link from "next/link";
import Image from "next/image";
import { useSearchParams } from "next/navigation";
import { User, ArrowRight, AlertCircle } from "lucide-react";
import { signIn } from "next-auth/react";
import PasswordInput from "@/components/PasswordInput";

function sanitizeCallbackUrl(raw: string | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) {
    return "/";
  }
  return raw;
}

/**
 * Pantalla de inicio de sesión de KONTENIDO
 * Admite autenticación por usuario o correo + clave con "ojito" para ver/ocultar,
 * y Google OAuth con logotipo oficial.
 */
function LoginContent() {
  const searchParams = useSearchParams();
  const callbackUrl = sanitizeCallbackUrl(searchParams.get("callbackUrl"));
  const registerQuerySuffix =
    callbackUrl !== "/" ? `&callbackUrl=${encodeURIComponent(callbackUrl)}` : "";

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    const formData = new FormData(e.currentTarget);
    const identifier = formData.get("identifier") as string;
    const password = formData.get("password") as string;

    try {
      const res = await signIn("credentials", {
        identifier,
        password,
        redirect: false,
      });

      if (res?.error) {
        setError("Credenciales inválidas. Verifica tu correo o usuario y contraseña.");
        setLoading(false);
        return;
      }

      // Si no hay callbackUrl explícito, redirigir a la raíz para que el router/layout derive según rol
      window.location.href = callbackUrl !== "/" ? callbackUrl : "/";
    } catch (err: any) {
      setError("Error al iniciar sesión. Inténtalo de nuevo.");
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[calc(100vh-4rem)] flex items-center justify-center p-4 bg-slate-950">
      <div className="max-w-md w-full bg-slate-900 border border-slate-800 rounded-3xl p-6 sm:p-8 shadow-2xl relative">
        <div className="text-center mb-6">
          {/* Logo oficial KONTENIDO */}
          <div className="flex justify-center mb-4">
            <Image
              src="/img/logo.png"
              alt="KONTENIDO"
              width={200}
              height={34}
              priority
              className="h-9 w-auto object-contain"
            />
          </div>
          <h1 className="text-2xl font-black text-white tracking-tight">Iniciar Sesión</h1>
          <p className="text-slate-400 text-xs mt-1">
            Accede a tu cuenta de KONTENIDO para gestionar o ver creaciones.
          </p>
        </div>

        {/* 1. Botón de inicio rápido con Google */}
        <button
          type="button"
          onClick={() => signIn("google", { callbackUrl })}
          className="w-full flex items-center justify-center gap-3 bg-white text-slate-900 hover:bg-slate-100 font-semibold py-2.5 px-4 rounded-xl transition text-sm mb-5 shadow-sm"
        >
          <svg className="w-4 h-4" viewBox="0 0 24 24">
            <path
              fill="#4285F4"
              d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.66-5.17 3.66-9.17z"
            />
            <path
              fill="#34A853"
              d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.1-6.72-4.93H1.25v3.15C3.27 21.41 7.34 24 12 24z"
            />
            <path
              fill="#FBBC05"
              d="M5.28 14.27c-.25-.72-.38-1.49-.38-2.27s.13-1.55.38-2.27V6.58H1.25C.45 8.18 0 9.99 0 12s.45 3.82 1.25 5.42l4.03-3.15z"
            />
            <path
              fill="#EA4335"
              d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.34 0 3.27 2.59 1.25 6.58l4.03 3.15c.95-2.83 3.6-4.98 6.72-4.98z"
            />
          </svg>
          Continuar con Google
        </button>
        <p className="text-[11px] text-slate-400 text-center -mt-3 mb-5">
          Si es tu primera vez y quieres <strong className="text-rose-400">vender contenido</strong>,{" "}
          <Link href="/registro?rol=creador" className="text-rose-400 underline font-semibold">
            regístrate como Creador/a aquí
          </Link>
          .
        </p>

        <div className="relative flex items-center justify-center my-6">
          <div className="absolute inset-0 flex items-center">
            <div className="w-full border-t border-slate-800" />
          </div>
          <div className="relative flex justify-center text-xs uppercase">
            <span className="bg-slate-900 px-4 text-[11px] font-semibold text-slate-500 tracking-wider">
              O con tus credenciales
            </span>
          </div>
        </div>

        {error && (
          <div className="mb-4 p-3 bg-red-950/60 border border-red-500/40 rounded-xl text-red-300 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              Correo electrónico o Nombre de usuario
            </label>
            <div className="relative">
              <span className="absolute left-3.5 top-3 text-slate-500 text-sm">
                <User className="w-4 h-4" />
              </span>
              <input
                name="identifier"
                type="text"
                required
                placeholder="ej: tu_usuario o tu@correo.com"
                className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2.5 pl-10 pr-4 text-white placeholder-slate-600 text-sm focus:outline-hidden focus:border-rose-500 focus:ring-1 focus:ring-rose-500 transition"
              />
            </div>
          </div>

          <div>
            {/* Campo de contraseña con ojito para alternar visibilidad */}
            <PasswordInput
              name="password"
              label="Contraseña"
              required
              placeholder="••••••••"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full flex items-center justify-center gap-2 bg-rose-600 hover:bg-rose-700 text-white font-bold py-3 px-4 rounded-xl transition text-sm shadow-lg shadow-rose-600/20 disabled:opacity-50 mt-1"
          >
            {loading ? "Iniciando..." : "Entrar a KONTENIDO"}
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>

        <div className="mt-6 pt-5 border-t border-slate-800 space-y-2.5 text-center">
          <p className="text-xs text-slate-400">
            ¿Aún no tienes cuenta? Regístrate indicando qué eres en KONTENIDO:
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <Link
              href={`/registro?rol=creador${registerQuerySuffix}`}
              className="px-3 py-2 rounded-xl bg-rose-600/15 border border-rose-500/40 text-rose-300 hover:bg-rose-600 hover:text-white text-xs font-bold transition"
            >
              Creador de Contenido
            </Link>
            <Link
              href={`/registro?rol=consumidor${registerQuerySuffix}`}
              className="px-3 py-2 rounded-xl bg-sky-600/15 border border-sky-500/40 text-sky-300 hover:bg-sky-600 hover:text-white text-xs font-bold transition"
            >
              Consumidor
            </Link>
            <Link
              href={`/registro?rol=agencia${registerQuerySuffix}`}
              className="px-3 py-2 rounded-xl bg-indigo-600/15 border border-indigo-500/40 text-indigo-300 hover:bg-indigo-600 hover:text-white text-xs font-bold transition"
            >
              Agencia
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-[calc(100vh-4rem)] flex items-center justify-center p-4 bg-slate-950 text-slate-400 text-sm">
          Cargando inicio de sesión...
        </div>
      }
    >
      <LoginContent />
    </Suspense>
  );
}
