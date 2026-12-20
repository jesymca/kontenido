"use client";

import { useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { updateProfileAction } from "@/actions/creator";
import UsernameAvailabilityInput from "@/components/UsernameAvailabilityInput";
import {
  validateNoExternalContact,
  validateUsernameNoExternalContact,
} from "@/lib/contentFilter";
import { CREATOR_CATEGORIES } from "@/lib/creatorCategories";
import {
  COUNTRIES,
  IDENTITY_GENDERS,
  isVenezuelanUser,
  normalizeGenderValue,
  parseInterestedIn,
  type IdentityGenderValue,
} from "@/lib/countries";
import ImageCropModal from "@/components/ImageCropModal";
import MediaCaptureModal from "@/components/MediaCaptureModal";
import { uploadFileToR2 } from "@/lib/uploadClient";
import {
  Check,
  AlertCircle,
  Save,
  Camera,
  Image as ImageIcon,
  ShieldCheck,
  ShieldAlert,
  ArrowRight,
  Upload,
  Smile,
  AtSign,
  Move,
  Smartphone,
  Bot,
  Flame,
  Heart,
} from "lucide-react";
import Link from "next/link";

const QUICK_EMOJIS = [
  "🔥", "💋", "✨", "👑", "📸", "🌴", "💖", "😍", "😈", "🥂", "💎", "⭐", "🎉", "👀",
  "🌹", "💄", "💃", "🎀", "🍒", "🍑", "🍾", "💘", "🥰", "👸", "👙", "👠", "💸", "🦄"
];

interface Profile {
  displayName: string;
  bio: string | null;
  subscriptionPriceKoin: number;
  creatorCategory?: string | null;
  isPublished: number;
  isAiGenerated?: number;
  avatarKey?: string | null;
  bannerKey?: string | null;
}

interface Props {
  profile?: Profile | null;
  username: string;
  kycStatus?: "NONE" | "PENDING" | "APPROVED" | "REJECTED";
  managedCreatorId?: string;
  initialCountry?: string;
  initialGender?: string | null;
  initialInterestedIn?: string | null;
}

export default function ProfileForm({
  profile,
  username,
  kycStatus = "NONE",
  managedCreatorId,
  initialCountry = "VE",
  initialGender = null,
  initialInterestedIn = null,
}: Props) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [displayNameState, setDisplayNameState] = useState(profile?.displayName || username);
  const [activeUsername, setActiveUsername] = useState(username);
  const [isUsernameValid, setIsUsernameValid] = useState(true);
  const [bioState, setBioState] = useState(profile?.bio || "");
  // Si el usuario aún no definió su identidad real (initialGender null y no es gestionado por agencia), iniciar vacío para que elija explícitamente
  const [creatorCategory, setCreatorCategory] = useState<IdentityGenderValue | "">(
    normalizeGenderValue(initialGender) ||
      (managedCreatorId ? normalizeGenderValue(profile?.creatorCategory) || "MUJER" : "")
  );
  const [interestedIn, setInterestedIn] = useState<IdentityGenderValue[]>(
    parseInterestedIn(initialInterestedIn)
  );
  const [countryState, setCountryState] = useState(initialCountry || "VE");
  const isVenezuela = isVenezuelanUser(countryState);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const toggleInterestedIn = (val: IdentityGenderValue) => {
    setInterestedIn((prev) =>
      prev.includes(val) ? prev.filter((item) => item !== val) : [...prev, val]
    );
  };

  const handleInsertEmoji = (emoji: string) => {
    setBioState((prev) => prev + emoji);
    if (textareaRef.current) {
      textareaRef.current.focus();
    }
  };

  const handleInsertMention = () => {
    setBioState((prev) => prev + " @");
    if (textareaRef.current) {
      textareaRef.current.focus();
    }
  };

  // Estados de imágenes
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [bannerFile, setBannerFile] = useState<File | null>(null);
  const [bannerPreview, setBannerPreview] = useState<string | null>(null);

  // Estados de recorte interactivo
  const [cropModalData, setCropModalData] = useState<{
    imageSrc: string;
    aspectRatio: number;
    title: string;
    description: string;
    type: "banner" | "avatar";
    originalFileName: string;
  } | null>(null);

  // Estados de cámara en vivo (trasera o selfie)
  const [cameraModalData, setCameraModalData] = useState<{
    type: "banner" | "avatar";
    defaultFacingMode: "user" | "environment";
    title: string;
  } | null>(null);

  const [uploadProgress, setUploadProgress] = useState<string | null>(null);

  // Subir archivo a Cloudflare R2 vía URL prefirmada con respaldo same-origin
  const uploadToR2 = async (file: File, category: "avatar" | "banner") => {
    const uploaded = await uploadFileToR2(file, category);
    return uploaded.key;
  };

  // Manejo de selección y encuadre/recorte interactivo de imágenes
  const handleBannerSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) {
      const url = URL.createObjectURL(f);
      setCropModalData({
        imageSrc: url,
        aspectRatio: 3 / 1, // Proporción panorámica de portada (1200 x 400)
        title: "Encuadrar Foto de Portada (Banner)",
        description: "Arrastra la foto hacia arriba/abajo y ajusta el zoom para que se vea la parte superior deseada.",
        type: "banner",
        originalFileName: f.name,
      });
    }
  };

  const handleAvatarSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) {
      const url = URL.createObjectURL(f);
      setCropModalData({
        imageSrc: url,
        aspectRatio: 1, // Cuadrado para foto de perfil
        title: "Encuadrar Foto de Perfil (Avatar)",
        description: "Arrastra para centrar el rostro y ajusta el zoom.",
        type: "avatar",
        originalFileName: f.name,
      });
    }
  };

  const handleCropConfirm = (croppedBlob: Blob, croppedPreviewUrl: string) => {
    if (!cropModalData) return;

    const file = new File(
      [croppedBlob],
      cropModalData.originalFileName.replace(/\.[^/.]+$/, "") + "_cropped.jpg",
      { type: "image/jpeg" }
    );

    if (cropModalData.type === "banner") {
      setBannerFile(file);
      setBannerPreview(croppedPreviewUrl);
    } else {
      setAvatarFile(file);
      setAvatarPreview(croppedPreviewUrl);
    }

    setCropModalData(null);
  };

  // Manejo de captura directa de foto desde cámara del teléfono (trasera o selfie)
  const handleCameraCapture = (file: File) => {
    if (!cameraModalData) return;

    const url = URL.createObjectURL(file);
    const isBanner = cameraModalData.type === "banner";

    setCropModalData({
      imageSrc: url,
      aspectRatio: isBanner ? 3 / 1 : 1,
      title: isBanner ? "Encuadrar Foto de Portada (Banner)" : "Encuadrar Foto de Perfil (Avatar)",
      description: isBanner
        ? "Arrastra la foto hacia arriba/abajo y ajusta el zoom para que se vea la parte superior deseada."
        : "Arrastra para centrar el rostro y ajusta el zoom.",
      type: cameraModalData.type,
      originalFileName: file.name,
    });

    setCameraModalData(null);
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!isUsernameValid) {
      setError("Por favor elige un nombre de usuario disponible antes de guardar.");
      return;
    }

    if (!creatorCategory) {
      setError("Por favor indica qué eres: Hombre, Mujer, Pareja o Transgénero.");
      return;
    }

    if (!managedCreatorId && interestedIn.length === 0) {
      setError(
        "Por favor selecciona al menos una opción en '¿A quién estás interesado/a en conocer?' para KOMESTIBLE."
      );
      return;
    }

    setLoading(true);
    setError(null);
    setSuccess(false);

    const formEl = e.currentTarget;
    const formData = new FormData(formEl);
    formData.set("creatorCategory", creatorCategory);
    formData.delete("interestedIn");
    for (const item of interestedIn) {
      formData.append("interestedIn", item);
    }

    const checkName = validateNoExternalContact(formData.get("displayName") as string, "El nombre para mostrar");
    if (!checkName.valid) {
      setError(checkName.error || "Contenido no permitido.");
      setLoading(false);
      return;
    }
    const checkBio = validateNoExternalContact(formData.get("bio") as string, "La biografía");
    if (!checkBio.valid) {
      setError(checkBio.error || "Contenido no permitido.");
      setLoading(false);
      return;
    }
    const proposedUsername = (formData.get("username") as string | null)?.trim();
    if (proposedUsername) {
      const checkUser = validateUsernameNoExternalContact(proposedUsername);
      if (!checkUser.valid) {
        setError(checkUser.error || "Nombre de usuario no permitido.");
        setLoading(false);
        return;
      }
    }

    try {
      if (avatarFile) {
        setUploadProgress("Subiendo foto de perfil...");
        const avatarKey = await uploadToR2(avatarFile, "avatar");
        formData.set("avatarKey", avatarKey);
      }

      if (bannerFile) {
        setUploadProgress("Subiendo foto de portada...");
        const bannerKey = await uploadToR2(bannerFile, "banner");
        formData.set("bannerKey", bannerKey);
      }

      setUploadProgress("Guardando cambios de perfil...");
      const res = await updateProfileAction(formData);
      if (res.error) {
        setError(res.error);
        setLoading(false);
        setUploadProgress(null);
        return;
      }

      if (res.username) {
        setActiveUsername(res.username);
      }

      setSuccess(true);
      setTimeout(() => setSuccess(false), 3500);
      setLoading(false);
      setUploadProgress(null);
      router.refresh();
    } catch (err: any) {
      setError(err.message || "Error al actualizar perfil.");
      setLoading(false);
      setUploadProgress(null);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {error && (
        <div className="p-3.5 bg-red-950/60 border border-red-500/40 rounded-xl text-red-300 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {success && (
        <div className="p-3.5 bg-emerald-950/60 border border-emerald-500/40 rounded-xl text-emerald-300 text-xs flex items-center gap-2">
          <Check className="w-4 h-4 shrink-0 text-emerald-400" />
          <span>¡Perfil actualizado con éxito! Ya puedes ver los cambios en tu perfil público.</span>
        </div>
      )}

      {/* 1. SECCIÓN DE IMÁGENES: BANNER Y AVATAR */}
      <div className="space-y-4">
        <label className="block text-xs font-bold text-white uppercase tracking-wider">
          Fotos de Portada y Perfil
        </label>

        {/* Banner de portada */}
        <div className="relative h-44 sm:h-52 w-full rounded-2xl overflow-hidden bg-slate-950 border border-slate-800 flex items-center justify-center group">
          {bannerPreview ? (
            <img src={bannerPreview} alt="Portada" className="w-full h-full object-cover" />
          ) : profile?.bannerKey ? (
            <div className="w-full h-full bg-gradient-to-r from-rose-950 via-purple-950 to-slate-900 flex items-center justify-center text-slate-500">
              <span className="text-xs text-slate-400">Portada actual cargada ✓</span>
            </div>
          ) : (
            <div className="text-center p-4">
              <ImageIcon className="w-8 h-8 text-slate-700 mx-auto mb-1" />
              <span className="text-xs text-slate-400 font-semibold block">
                Foto de Portada / Banner (1200 x 400 px)
              </span>
            </div>
          )}

          <div className="absolute bottom-3 right-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                setCameraModalData({
                  type: "banner",
                  defaultFacingMode: "environment",
                  title: "Tomar Foto de Portada con Cámara",
                })
              }
              className="px-3 py-1.5 bg-slate-900/95 hover:bg-slate-800 text-amber-300 text-xs font-semibold rounded-xl border border-amber-500/40 transition flex items-center gap-1.5 shadow-md"
              title="Abrir cámara del teléfono (trasera o selfie)"
            >
              <Smartphone className="w-3.5 h-3.5 text-amber-400" />
              <span>Usar Cámara</span>
            </button>

            <label className="px-3 py-1.5 bg-slate-900/95 hover:bg-slate-800 text-white text-xs font-semibold rounded-xl cursor-pointer border border-slate-700 transition flex items-center gap-1.5 shadow-md">
              <Camera className="w-3.5 h-3.5 text-rose-400" />
              <span>{bannerPreview || profile?.bannerKey ? "Galería" : "Subir Portada"}</span>
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handleBannerSelect}
              />
            </label>
          </div>
        </div>

        {/* Avatar / Foto de perfil */}
        <div className="flex items-center gap-4 pt-2">
          <div className="relative w-20 h-20 rounded-2xl bg-slate-950 border-2 border-slate-800 flex items-center justify-center overflow-hidden shrink-0 shadow-lg">
            {avatarPreview ? (
              <img src={avatarPreview} alt="Avatar" className="w-full h-full object-cover" />
            ) : profile?.avatarKey ? (
              <span className="text-xs text-emerald-400 font-bold">Foto ✓</span>
            ) : (
              <span className="text-xl font-bold text-white">
                {(profile?.displayName || username)[0]?.toUpperCase() || "K"}
              </span>
            )}
          </div>

          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() =>
                  setCameraModalData({
                    type: "avatar",
                    defaultFacingMode: "user", // Por defecto selfie para avatar
                    title: "Tomar Foto de Perfil (Selfie o Trasera)",
                  })
                }
                className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-amber-300 rounded-xl text-xs font-semibold transition inline-flex items-center gap-1.5 border border-amber-500/30"
                title="Tomar selfie o foto con la cámara del teléfono"
              >
                <Smartphone className="w-3.5 h-3.5 text-amber-400" />
                <span>Tomar con Cámara / Selfie</span>
              </button>

              <label className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold cursor-pointer transition inline-flex items-center gap-1.5 border border-slate-700">
                <Upload className="w-3.5 h-3.5 text-rose-400" />
                <span>Galería</span>
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={handleAvatarSelect}
                />
              </label>
            </div>
            <p className="text-[11px] text-slate-500 mt-1">
              Toma una selfie con la cámara frontal, usa la trasera o sube una imagen de tu galería.
            </p>
          </div>
        </div>
      </div>

      {/* 2. DATOS DE IDENTIDAD Y TEXTOS */}
      {managedCreatorId && (
        <input type="hidden" name="managedCreatorId" value={managedCreatorId} />
      )}
      <input type="hidden" name="creatorCategory" value={creatorCategory} />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 items-start">
        <div>
          <label className="block text-xs font-semibold text-slate-300 mb-2">
            Nombre para Mostrar (Público)
          </label>
          <input
            name="displayName"
            type="text"
            required
            value={displayNameState}
            onChange={(e) => setDisplayNameState(e.target.value)}
            placeholder="ej: Vanessa Gómez"
            className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2.5 px-3.5 text-white text-sm focus:border-rose-500 focus:outline-hidden"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-300 mb-2">
            ¿Qué eres? (Identidad del Perfil) <span className="text-rose-400">*</span>
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {IDENTITY_GENDERS.map((cat) => (
              <button
                key={cat.value}
                type="button"
                onClick={() => setCreatorCategory(cat.value)}
                className={`py-2 px-2.5 rounded-xl text-xs font-bold border transition cursor-pointer ${
                  creatorCategory === cat.value
                    ? "bg-rose-600 text-white border-rose-500 shadow-md shadow-rose-600/20"
                    : "bg-slate-950 text-slate-300 border-slate-800 hover:border-slate-700"
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>
        </div>

        {!managedCreatorId && (
          <div className="sm:col-span-2 p-4 bg-gradient-to-r from-rose-950/35 via-slate-950 to-amber-950/25 border border-rose-500/30 rounded-2xl space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-bold text-white flex items-center gap-1.5">
                <Flame className="w-4 h-4 text-rose-500 fill-rose-500" />
                ¿A quién estás interesado/a en conocer? <span className="text-rose-400">*</span>
              </label>
              <button
                type="button"
                onClick={() =>
                  setInterestedIn(
                    interestedIn.length === IDENTITY_GENDERS.length
                      ? []
                      : IDENTITY_GENDERS.map((g) => g.value)
                  )
                }
                className="text-[11px] font-bold text-amber-300 hover:text-amber-200 underline cursor-pointer"
              >
                {interestedIn.length === IDENTITY_GENDERS.length
                  ? "Desmarcar todos"
                  : "Seleccionar todos"}
              </button>
            </div>
            <p className="text-[11px] text-slate-400">
              Esta preferencia se utiliza en la sección gratuita <strong className="text-rose-300">KOMESTIBLE</strong> (estilo Badoo) para mostrarte personas compatibles contigo. Puedes elegir una o varias opciones.
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
              {IDENTITY_GENDERS.map((opt) => {
                const active = interestedIn.includes(opt.value);
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => toggleInterestedIn(opt.value)}
                    aria-pressed={active}
                    className={`py-2.5 px-3 rounded-xl text-xs font-bold border transition flex items-center justify-center gap-1.5 cursor-pointer ${
                      active
                        ? "bg-gradient-to-r from-rose-600 to-pink-600 text-white border-rose-400 shadow-md shadow-rose-600/25"
                        : "bg-slate-900 text-slate-300 border-slate-800 hover:border-slate-700"
                    }`}
                  >
                    <Heart className={`w-3.5 h-3.5 ${active ? "fill-white" : ""}`} />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div>
          <UsernameAvailabilityInput
            initialUsername={activeUsername}
            currentUsername={activeUsername}
            displayNameHint={displayNameState}
            label="Nombre de Usuario (Enlace del perfil)"
            onValidityChange={(valid) => setIsUsernameValid(valid)}
          />
        </div>

        {!managedCreatorId && (
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-2">
              País de Residencia (Define métodos de cobro)
            </label>
            <select
              name="country"
              value={countryState}
              onChange={(e) => setCountryState(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2.5 px-3.5 text-white text-sm focus:border-rose-500 focus:outline-hidden"
            >
              {COUNTRIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.flag} {c.name}
                </option>
              ))}
            </select>
            <p className="text-[10px] text-slate-500 mt-1">
              {isVenezuela
                ? "Modo Venezuela: retiros en Bolívares (Banco/PagoMóvil) o Binance USDT."
                : "Modo Internacional: todos tus pagos y retiros se procesan directamente en USDT."}
            </p>
          </div>
        )}
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <label className="block text-xs font-semibold text-slate-300">
            Biografía y Texto de Bienvenida (Con Emojis y menciones)
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowEmojiPicker(!showEmojiPicker)}
              className="p-1.5 text-slate-400 hover:text-amber-400 rounded-lg hover:bg-slate-800 transition flex items-center gap-1 text-xs font-semibold"
              title="Insertar Emojis"
            >
              <Smile className="w-4 h-4 text-amber-400" />
              <span className="hidden sm:inline">Emojis</span>
            </button>
            <button
              type="button"
              onClick={handleInsertMention}
              className="p-1.5 text-slate-400 hover:text-rose-400 rounded-lg hover:bg-slate-800 transition flex items-center gap-1 text-xs font-semibold"
              title="Mencionar usuario"
            >
              <AtSign className="w-4 h-4 text-rose-400" />
              <span className="hidden sm:inline">Mencionar</span>
            </button>
          </div>
        </div>

        {/* Selector de Emojis Rápido para Biografía */}
        {showEmojiPicker && (
          <div className="p-3 bg-slate-950 border border-slate-800 rounded-2xl flex items-center gap-2 flex-wrap animate-in fade-in duration-150">
            {QUICK_EMOJIS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => handleInsertEmoji(emoji)}
                className="text-lg p-1 hover:scale-125 transition-transform"
              >
                {emoji}
              </button>
            ))}
          </div>
        )}

        <textarea
          ref={textareaRef}
          name="bio"
          rows={3}
          value={bioState}
          onChange={(e) => setBioState(e.target.value)}
          placeholder="¡Hola! Bienvenidos a mi perfil oficial en KONTENIDO 💋 Subo contenido exclusivo todas las semanas ✨"
          className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2.5 px-3.5 text-white text-sm focus:border-rose-500 focus:outline-hidden resize-none leading-relaxed"
        />

        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
          <span>No se permiten teléfonos, Telegram, Instagram, TikTok, enlaces ni contacto externo.</span>
          <span className="shrink-0">{bioState.length} caracteres</span>
        </div>
      </div>

      {/* 3. ESTADO DE VERIFICACIÓN (KYC) */}
      <div className="p-4 bg-slate-950 border border-slate-800 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div
            className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
              kycStatus === "APPROVED"
                ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/30"
                : kycStatus === "PENDING"
                ? "bg-amber-500/20 text-amber-400 border border-amber-500/30 animate-pulse"
                : "bg-amber-500/10 text-amber-500 border border-amber-500/20"
            }`}
          >
            {kycStatus === "APPROVED" ? (
              <ShieldCheck className="w-5 h-5" />
            ) : (
              <ShieldAlert className="w-5 h-5" />
            )}
          </div>
          <div>
            <h4 className="text-white text-xs font-bold">
              {kycStatus === "APPROVED"
                ? "Cuenta Verificada por Super Admin ✓"
                : kycStatus === "PENDING"
                ? "Verificación de Cédula en Revisión"
                : "FALTA VERIFICAR: Cédula y Mayoría de Edad"}
            </h4>
            <p className="text-slate-400 text-[11px] mt-0.5">
              {kycStatus === "APPROVED"
                ? "Tu documento fue validado. Tu insignia de Verificada está activa en tu perfil."
                : kycStatus === "PENDING"
                ? "Tus fotos están siendo revisadas por la administración. Pronto recibirás la aprobación."
                : isVenezuela
                ? "Debes subir tu cédula venezolana (o pasaporte) y selfie para que tu cuenta aparezca Verificada."
                : "Debes subir tu documento de identidad o pasaporte vigente y selfie para que tu cuenta aparezca Verificada."}
            </p>
          </div>
        </div>

        {kycStatus !== "APPROVED" && (
          <Link
            href="/panel/kyc"
            className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs rounded-xl transition shrink-0 flex items-center gap-1.5 shadow-md shadow-rose-600/20"
          >
            <span>{kycStatus === "PENDING" ? "Ver mis Documentos" : "Validar mi Cédula"}</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        )}
      </div>

      {/* 4. PRECIO BASE DE SUSCRIPCIÓN */}
      <div>
        <label className="block text-xs font-semibold text-slate-300 mb-1.5">
          Precio Base de Suscripción Mensual (en KOIN)
        </label>
        <div className="relative">
          <span className="absolute left-3.5 top-2.5 text-amber-400 text-xs font-bold">🪙 KOIN</span>
          <input
            name="subscriptionPriceKoin"
            type="number"
            step="0.5"
            min="1"
            required
            defaultValue={profile?.subscriptionPriceKoin || 10.0}
            className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2.5 pl-20 pr-4 text-white text-sm focus:border-rose-500 focus:outline-hidden"
          />
        </div>
        <div className="flex items-center justify-between text-[11px] text-slate-500 mt-1">
          <span>1 KOIN ≈ 1 USDT.</span>
          <Link
            href="/panel/suscripciones"
            className="text-rose-400 hover:underline font-semibold"
          >
            Configurar hasta 3 planes de suscripción (1 mes, 3 meses, etc.) ➔
          </Link>
        </div>
      </div>

      {/* 5. VISIBILIDAD */}
      <div className="p-4 bg-slate-950 border border-slate-800 rounded-2xl flex items-center justify-between">
        <div>
          <span className="text-xs font-bold text-white block">Perfil público publicado</span>
          <span className="text-[11px] text-slate-500">
            Si está desactivado, el perfil permanece como borrador privado.
          </span>
        </div>
        <input
          type="checkbox"
          name="isPublished"
          defaultChecked={profile?.isPublished === 1}
          className="h-5 w-5 rounded border-slate-700 bg-slate-900 text-rose-600 focus:ring-rose-500 cursor-pointer"
        />
      </div>

      {/* 6. IDENTIFICACIÓN DE CONTENIDO CREADO POR INTELIGENCIA ARTIFICIAL (IA) */}
      <div className="p-4 sm:p-5 bg-gradient-to-r from-slate-950 via-slate-950 to-cyan-950/20 border border-slate-800 rounded-2xl flex items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-cyan-500/10 border border-cyan-500/20 text-cyan-400 flex items-center justify-center shrink-0 mt-0.5 shadow-sm">
            <Bot className="w-5 h-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-white">
                Contenido Creado por Inteligencia Artificial (IA)
              </span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-cyan-500/20 text-cyan-300 border border-cyan-500/30">
                Transparencia IA
              </span>
            </div>
            <span className="text-[11px] text-slate-400 block mt-1 leading-relaxed">
              Activa este switch si las fotos, videos o modelos de este perfil son generados o renderizados con IA. Tu perfil y publicaciones lucirán una insignia oficial de <strong>CREADO CON IA</strong> para que los consumidores estén informados.
            </span>
          </div>
        </div>
        <label className="relative inline-flex items-center cursor-pointer shrink-0">
          <input
            type="checkbox"
            name="isAiGenerated"
            defaultChecked={profile?.isAiGenerated === 1}
            className="sr-only peer"
          />
          <div className="w-11 h-6 bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-cyan-600"></div>
        </label>
      </div>

      {uploadProgress && (
        <div className="p-3 bg-slate-950 border border-rose-500/30 rounded-xl text-rose-400 text-xs font-medium text-center animate-pulse">
          {uploadProgress}
        </div>
      )}

      <button
        type="submit"
        disabled={loading}
        className="w-full flex items-center justify-center gap-2 bg-rose-600 hover:bg-rose-700 text-white font-bold py-3.5 px-4 rounded-xl transition text-sm shadow-lg shadow-rose-600/30 disabled:opacity-50"
      >
        <Save className="w-4 h-4" />
        {loading ? "Guardando en Cloudflare R2..." : "Guardar Cambios del Perfil"}
      </button>

      {/* Modal de recorte interactivo para encuadrar la parte superior o deseada de la foto */}
      {cropModalData && (
        <ImageCropModal
          imageSrc={cropModalData.imageSrc}
          aspectRatio={cropModalData.aspectRatio}
          title={cropModalData.title}
          description={cropModalData.description}
          onConfirm={handleCropConfirm}
          onCancel={() => setCropModalData(null)}
        />
      )}

      {/* Modal de captura con cámara del teléfono (trasera o selfie) */}
      {cameraModalData && (
        <MediaCaptureModal
          mode="photo"
          defaultFacingMode={cameraModalData.defaultFacingMode}
          title={cameraModalData.title}
          onCapture={handleCameraCapture}
          onClose={() => setCameraModalData(null)}
        />
      )}
    </form>
  );
}
