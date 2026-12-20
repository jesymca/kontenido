"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Copy, Check, ArrowRight, AlertCircle, CheckCircle2 } from "lucide-react";
import { submitTopupAction } from "@/actions/wallet";

interface Props {
  trc20Address: string;
  bep20Address: string;
  binancePayId?: string | null;
  initialAmount?: string;
  returnTo?: string | null;
}

const QUICK_AMOUNTS = ["10", "25", "50", "100"];

export default function WalletTopupForm({
  trc20Address,
  bep20Address,
  binancePayId,
  initialAmount = "",
  returnTo = null,
}: Props) {
  const router = useRouter();
  const [copiedNetwork, setCopiedNetwork] = useState<string | null>(null);
  const [amountUsdt, setAmountUsdt] = useState<string>(initialAmount);
  const [reference, setReference] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const copyToClipboard = (text: string, network: string) => {
    navigator.clipboard.writeText(text);
    setCopiedNetwork(network);
    setTimeout(() => setCopiedNetwork(null), 2000);
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setSuccess(null);

    const formData = new FormData(e.currentTarget);

    try {
      const res = await submitTopupAction(formData);
      if (res.error) {
        setError(res.error);
        setLoading(false);
        return;
      }

      setSuccess(
        res.message ||
          "Comprobante enviado. Validaremos tu transacción y acreditaremos tus KOIN en breve."
      );
      setReference("");
      router.refresh();
      setLoading(false);
    } catch {
      setError("Error enviando solicitud de recarga. Intenta nuevamente.");
      setLoading(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Direcciones USDT de depósito */}
      <div className="space-y-3">
        {/* TRC20 */}
        <div className="p-3.5 bg-slate-950 border border-slate-800 rounded-2xl">
          <div className="flex items-center justify-between text-xs mb-1">
            <span className="font-bold text-white flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-red-500" />
              USDT (Red TRC20 / Tron)
            </span>
            <button
              type="button"
              onClick={() => copyToClipboard(trc20Address, "TRC20")}
              className="text-xs text-rose-400 hover:text-white flex items-center gap-1 transition"
            >
              {copiedNetwork === "TRC20" ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="text-emerald-400">¡Copiado!</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copiar</span>
                </>
              )}
            </button>
          </div>
          <p className="font-mono text-[11px] text-slate-400 break-all select-all">
            {trc20Address}
          </p>
        </div>

        {/* BEP20 */}
        <div className="p-3.5 bg-slate-950 border border-slate-800 rounded-2xl">
          <div className="flex items-center justify-between text-xs mb-1">
            <span className="font-bold text-white flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-amber-500" />
              USDT (Red BEP20 / BNB Chain)
            </span>
            <button
              type="button"
              onClick={() => copyToClipboard(bep20Address, "BEP20")}
              className="text-xs text-rose-400 hover:text-white flex items-center gap-1 transition"
            >
              {copiedNetwork === "BEP20" ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="text-emerald-400">¡Copiado!</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copiar</span>
                </>
              )}
            </button>
          </div>
          <p className="font-mono text-[11px] text-slate-400 break-all select-all">
            {bep20Address}
          </p>
        </div>

        {/* Binance Pay ID */}
        {binancePayId && (
          <div className="p-3.5 bg-slate-950 border border-amber-500/40 rounded-2xl">
            <div className="flex items-center justify-between text-xs mb-1">
              <span className="font-bold text-amber-300 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
                Binance ID / Binance Pay (Sin Comisión de Red)
              </span>
              <button
                type="button"
                onClick={() => copyToClipboard(binancePayId, "BINANCE_ID")}
                className="text-xs text-amber-400 hover:text-white flex items-center gap-1 transition"
              >
                {copiedNetwork === "BINANCE_ID" ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                    <span className="text-emerald-400">¡Copiado!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copiar ID</span>
                  </>
                )}
              </button>
            </div>
            <p className="font-mono text-xs font-bold text-white break-all select-all">
              {binancePayId}
            </p>
            <span className="text-[10px] text-slate-400 mt-1 block">
              En tu app de Binance ve a <strong>Pagar (Binance Pay) → Enviar</strong> e introduce este ID.
            </span>
          </div>
        )}
      </div>

      <div className="p-3 bg-slate-950/70 border border-slate-800 rounded-xl text-[11px] text-slate-400">
        💡 <strong>Vías disponibles:</strong> Puedes transferir por <strong>TRC20</strong>, <strong>BEP20</strong> o directamente por <strong>Binance Pay ID</strong>. Tras completar el pago, ingresa el monto y el TXID / Referencia para validar y acreditar tu saldo.
      </div>

      {error && (
        <div className="p-3 bg-red-950/60 border border-red-500/40 rounded-xl text-red-300 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {success && (
        <div className="p-3.5 bg-emerald-950/60 border border-emerald-500/40 rounded-xl text-emerald-300 text-xs space-y-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
            <span>{success}</span>
          </div>
          {returnTo && (
            <Link
              href={returnTo}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] transition"
            >
              Volver al perfil para desbloquear
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          )}
        </div>
      )}

      {/* Formulario de reporte de recarga */}
      <form onSubmit={handleSubmit} className="space-y-4 pt-1">
        <div>
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <label className="block text-xs font-semibold text-slate-300">
              Monto transferido en USDT (1 USDT = 1 KOIN)
            </label>
            <div className="flex items-center gap-1">
              {QUICK_AMOUNTS.map((amt) => (
                <button
                  key={amt}
                  type="button"
                  onClick={() => setAmountUsdt(amt)}
                  className={`px-2 py-0.5 rounded-md text-[10px] font-bold border transition ${
                    amountUsdt === amt
                      ? "bg-rose-600 text-white border-rose-500"
                      : "bg-slate-950 text-slate-400 border-slate-800 hover:text-white"
                  }`}
                >
                  ${amt}
                </button>
              ))}
            </div>
          </div>
          <input
            name="amountUsdt"
            type="number"
            step="0.01"
            min="1"
            required
            value={amountUsdt}
            onChange={(e) => setAmountUsdt(e.target.value)}
            placeholder="ej: 25.00"
            className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2.5 px-3.5 text-white text-sm focus:border-rose-500 focus:outline-hidden"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-300 mb-1.5">
            TX Hash (Identificador de la transacción de Binance / Wallet)
          </label>
          <input
            name="reference"
            type="text"
            required
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            placeholder="ej: 0x7a8b... o TXID de Binance"
            className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2.5 px-3.5 text-white text-sm font-mono focus:border-rose-500 focus:outline-hidden"
          />
        </div>

        <button
          type="submit"
          disabled={loading}
          className="w-full flex items-center justify-center gap-2 bg-rose-600 hover:bg-rose-700 text-white font-bold py-3 px-4 rounded-xl transition text-sm shadow-md shadow-rose-600/30 disabled:opacity-50"
        >
          {loading ? "Enviando comprobante..." : "Enviar Comprobante de Recarga"}
          <ArrowRight className="w-4 h-4" />
        </button>
      </form>
    </div>
  );
}
