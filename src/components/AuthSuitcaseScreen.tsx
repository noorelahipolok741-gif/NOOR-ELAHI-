import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { AlertTriangle, Camera, Check, Copy, Eye, EyeOff, Loader2, Lock, Mail, Phone, RotateCcw, User, WifiOff, X } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { useBackOverlay } from '../hooks/useBackHandler';

interface AuthSuitcaseScreenProps {
  onGoogleLogin: (prefill: { name: string; password: string; photoUrl: string }) => Promise<void>;
  onEmailLogin?: (payload: {
    email: string;
    password: string;
    name: string;
    photoUrl: string;
    mode: 'login' | 'signup';
  }) => Promise<void>;
  onNumberLogin: (payload: {
    phone: string;
    password: string;
    name: string;
    photoUrl: string;
  }) => Promise<void>;
  onOpenReportModal?: () => void;
  onClose?: () => void;
  authLoading: boolean;
  authError: string;
  unauthorizedDomain?: string;
}

const SAVED_PROFILE_HINT_KEY = 'noor_elahi_login_hint_v1';
const LAST_LOGIN_VIDEO_IDX_KEY = 'noor_elahi_last_login_video_idx_v1';

const LOGIN_BG_VIDEOS = [
  '/assets/aistudio/Screencast_2026-11-29_165535_ae27e786.mp4',
  '/assets/aistudio/Screencast_2026-11-29_165634_cf751ca5.mp4',
  '/assets/aistudio/Screencast_2026-11-29_165711_60cb8995.mp4',
  '/assets/aistudio/Screencast_2026-11-29_165742_1091aa7b.mp4',
] as const;

function pickRandomDifferentStartIndex(): number {
  const total = LOGIN_BG_VIDEOS.length;
  try {
    const rawLast = localStorage.getItem(LAST_LOGIN_VIDEO_IDX_KEY);
    const lastIdx = rawLast !== null ? Number(rawLast) : -1;
    const candidates = Array.from({ length: total }, (_, i) => i).filter((i) => i !== lastIdx);
    const chosen = candidates[Math.floor(Math.random() * candidates.length)] ?? 0;
    localStorage.setItem(LAST_LOGIN_VIDEO_IDX_KEY, String(chosen));
    return chosen;
  } catch {
    return Math.floor(Math.random() * total);
  }
}

async function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const maxDim = 180;
        let w = img.width;
        let h = img.height;
        if (w > h) {
          if (w > maxDim) {
            h = Math.round((h * maxDim) / w);
            w = maxDim;
          }
        } else if (h > maxDim) {
          w = Math.round((w * maxDim) / h);
          h = maxDim;
        }
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve('');
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.72));
      };
      img.onerror = () => reject(new Error('Image load error'));
      img.src = String(reader.result);
    };
    reader.onerror = () => reject(new Error('File read error'));
    reader.readAsDataURL(file);
  });
}

function GoogleMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

export const AuthSuitcaseScreen: React.FC<AuthSuitcaseScreenProps> = ({
  onGoogleLogin,
  onEmailLogin,
  onNumberLogin,
  onOpenReportModal,
  onClose,
  authLoading,
  authError,
  unauthorizedDomain,
}) => {
  const isOnline = useOnlineStatus();
  const [showNumberForm, setShowNumberForm] = useState(false);
  const [showEmailForm, setShowEmailForm] = useState(false);
  const [emailMode, setEmailMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [emailPassword, setEmailPassword] = useState('');
  const [showEmailPassword, setShowEmailPassword] = useState(false);
  const [activeAction, setActiveAction] = useState<'google' | 'email' | 'number' | null>(null);
  useBackOverlay(showNumberForm, () => setShowNumberForm(false), 'auth-number-form');
  useBackOverlay(showEmailForm, () => setShowEmailForm(false), 'auth-email-form');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [photoUrl, setPhotoUrl] = useState('');
  const [copiedDomain, setCopiedDomain] = useState(false);
  const [profileSaved, setProfileSaved] = useState(false);
  const [formHintError, setFormHintError] = useState('');
  const [bgVideoIdx, setBgVideoIdx] = useState<number>(() => pickRandomDifferentStartIndex());
  const bgVideoRef = useRef<HTMLVideoElement | null>(null);
  const bgErrorCountRef = useRef<number>(0);

  useEffect(() => {
    if (!authLoading) {
      setActiveAction(null);
    }
  }, [authLoading]);

  const advanceBgVideo = useCallback(() => {
    setBgVideoIdx((prev) => {
      const next = (prev + 1) % LOGIN_BG_VIDEOS.length;
      try {
        localStorage.setItem(LAST_LOGIN_VIDEO_IDX_KEY, String(next));
      } catch {
        // Ignore storage error
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const el = bgVideoRef.current;
    if (!el) return;
    el.muted = true;
    el.defaultMuted = true;
    el.volume = 0;
    const playPromise = el.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {});
    }
  }, [bgVideoIdx]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(SAVED_PROFILE_HINT_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { name?: string; phone?: string; photoUrl?: string };
        if (parsed.name) setName(parsed.name);
        if (parsed.phone) setPhone(parsed.phone);
        if (parsed.photoUrl) setPhotoUrl(parsed.photoUrl);
      }
    } catch {
      // Ignore parse failure
    }
  }, []);

  const persistHint = () => {
    try {
      localStorage.setItem(
        SAVED_PROFILE_HINT_KEY,
        JSON.stringify({ name: name.trim(), phone: phone.trim(), photoUrl })
      );
      localStorage.setItem(
        'noor_elahi_pending_google_prefill',
        JSON.stringify({ name: name.trim(), password, photoUrl })
      );
    } catch {
      // Ignore quota error
    }
  };

  const handleSaveProfileSetup = () => {
    setFormHintError('');
    const cleanName = name.trim();
    const cleanPass = password.trim();
    if (!cleanName) {
      setProfileSaved(false);
      setFormHintError('অনুগ্রহ করে প্রথমে আপনার নাম লিখুন।');
      return;
    }
    if (!cleanPass || cleanPass.length < 4) {
      setProfileSaved(false);
      setFormHintError('কমপক্ষে ৪ অক্ষরের পাসওয়ার্ড লিখে তারপর সেভ করুন।');
      return;
    }
    persistHint();
    setProfileSaved(true);
  };

  const handlePhotoPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressImageToDataUrl(file);
      setPhotoUrl(compressed);
      setProfileSaved(false);
    } catch {
      // Ignore invalid image
    }
  };

  const currentBgSrc = LOGIN_BG_VIDEOS[bgVideoIdx];
  const nextBgSrc = LOGIN_BG_VIDEOS[(bgVideoIdx + 1) % LOGIN_BG_VIDEOS.length];

  return (
    <div className="h-[100dvh] w-full bg-[#04091a] text-slate-100 overflow-y-auto overflow-x-hidden overscroll-contain touch-pan-y pwa-scroll-container px-4 py-6 sm:p-6 relative">
      {/* Offline-Ready Muted Sequential Video Backdrop + Moving Blurred RGB Light Layer */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <video
          ref={bgVideoRef}
          key={currentBgSrc}
          src={currentBgSrc}
          muted
          autoPlay
          playsInline
          preload="auto"
          aria-hidden="true"
          onPlaying={() => {
            bgErrorCountRef.current = 0;
          }}
          onEnded={advanceBgVideo}
          onError={() => {
            if (bgErrorCountRef.current < LOGIN_BG_VIDEOS.length) {
              bgErrorCountRef.current += 1;
              advanceBgVideo();
            }
          }}
          className="absolute inset-0 w-full h-full object-cover scale-[1.06] blur-[4.5px] sm:blur-[5.5px] brightness-[0.8] saturate-[1.18] contrast-[1.05]"
        />
        <video
          key={`preload-${nextBgSrc}`}
          src={nextBgSrc}
          muted
          playsInline
          preload="auto"
          aria-hidden="true"
          className="hidden"
        />

        {/* Roaming Blurred RGB Color Glows (pure CSS, works 100% offline) */}
        <div
          className="rgb-orb-blue mix-blend-screen absolute -top-24 -left-24 w-80 h-80 sm:w-[28rem] sm:h-[28rem] rounded-full blur-[78px] sm:blur-[96px]"
          style={{ background: 'radial-gradient(circle, rgba(66,133,244,0.62) 0%, rgba(6,182,212,0.22) 45%, rgba(66,133,244,0) 72%)' }}
        />
        <div
          className="rgb-orb-red mix-blend-screen absolute top-1/4 -right-24 w-80 h-80 sm:w-[26rem] sm:h-[26rem] rounded-full blur-[82px] sm:blur-[100px]"
          style={{ background: 'radial-gradient(circle, rgba(234,67,53,0.54) 0%, rgba(236,72,153,0.22) 45%, rgba(234,67,53,0) 72%)' }}
        />
        <div
          className="rgb-orb-yellow mix-blend-screen absolute bottom-10 -left-16 w-72 h-72 sm:w-[24rem] sm:h-[24rem] rounded-full blur-[78px] sm:blur-[96px]"
          style={{ background: 'radial-gradient(circle, rgba(251,188,5,0.42) 0%, rgba(249,115,22,0.18) 45%, rgba(251,188,5,0) 72%)' }}
        />
        <div
          className="rgb-orb-green mix-blend-screen absolute -bottom-24 right-0 w-80 h-80 sm:w-[28rem] sm:h-[28rem] rounded-full blur-[82px] sm:blur-[100px]"
          style={{ background: 'radial-gradient(circle, rgba(52,168,83,0.54) 0%, rgba(16,185,129,0.22) 45%, rgba(52,168,83,0) 72%)' }}
        />
        <div
          className="rgb-orb-violet mix-blend-screen absolute top-1/3 left-1/4 w-72 h-72 sm:w-[24rem] sm:h-[24rem] rounded-full blur-[84px] sm:blur-[104px]"
          style={{ background: 'radial-gradient(circle, rgba(139,92,246,0.48) 0%, rgba(56,189,248,0.18) 45%, rgba(139,92,246,0) 72%)' }}
        />

        {/* Balanced Cinematic Contrast Scrim (preserves animation visibility while keeping UI crisp) */}
        <div className="absolute inset-0 bg-gradient-to-b from-slate-950/35 via-slate-950/25 to-slate-950/45" />
      </div>

      <div className="relative z-10 min-h-full w-full flex flex-col items-center justify-center py-2">
        <motion.div
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
          className="w-full max-w-md space-y-5"
        >
          {onClose && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900/85 hover:bg-slate-800 border border-slate-700/80 px-3.5 py-2 text-xs font-semibold text-slate-200 backdrop-blur-md transition active:scale-[0.97]"
              >
                <X className="w-3.5 h-3.5 text-cyan-300" />
                <span>লগইন ছাড়াই ফিরুন</span>
              </button>
            </div>
          )}
          {!isOnline && (
            <div className="rounded-2xl bg-amber-500/12 border border-amber-500/35 backdrop-blur-md px-3.5 py-2.5 flex items-center justify-center gap-2 text-xs font-medium text-amber-200">
              <WifiOff className="w-4 h-4 text-amber-400 shrink-0" />
              <span>আপনি অফলাইনে আছেন · প্রথমবার লগইন করতে ইন্টারনেট সংযোগ চালু করুন</span>
            </div>
          )}

          {/* Colorful Brand Header */}
          <div className="text-center space-y-2">
            <div className="relative inline-flex items-center justify-center">
              <div className="p-[2px] rounded-2xl bg-gradient-to-tr from-[#4285F4] via-[#EC4899] to-[#34A853] shadow-[0_10px_36px_rgba(6,182,212,0.35)]">
                <div className="w-16 h-16 rounded-[14px] bg-white/95 overflow-hidden">
                  <img src="/icon-192.png" alt="NOOR ELAHI" className="w-full h-full object-contain" />
                </div>
              </div>
            </div>
            <div className="space-y-0.5">
              <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight bg-gradient-to-r from-cyan-300 via-emerald-300 to-fuchsia-400 bg-clip-text text-transparent">
                NOOR ELAHI
              </h1>
              <p className="text-xs sm:text-sm font-medium text-cyan-200/85">
                স্মার্ট ডিজিটাল লার্নিং প্ল্যাটফর্ম
              </p>
            </div>
          </div>

          {/* Colorful Dark Glass Auth Card with Continuous Running RGB Border */}
          <div className="relative">
            {/* Soft Blurred Outer Running RGB Halo */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -inset-[3px] rounded-[28px] overflow-hidden blur-md opacity-70"
            >
              <div className="rgb-running-border-spinner" />
            </div>

            {/* Crisp Running RGB Border Frame */}
            <div className="relative rounded-[26px] p-[2.5px] overflow-hidden shadow-[0_24px_75px_rgba(2,6,23,0.9)]">
              <div aria-hidden="true" className="rgb-running-border-spinner" />

              <div className="relative z-10 rounded-[23.5px] bg-[#070d1f]/82 backdrop-blur-xl overflow-hidden">
                {/* Inner Subtle Colorful Ambient Tint */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 bg-gradient-to-br from-blue-500/[0.07] via-emerald-500/[0.04] to-fuchsia-500/[0.07]"
                />

                <div className="relative p-5 sm:p-6 space-y-4">
                  {/* Profile Photo & Name Setup Row */}
                  <div className="flex items-center gap-3.5">
                    <label className="relative w-16 h-16 rounded-2xl bg-gradient-to-br from-cyan-500/15 via-blue-500/10 to-purple-500/15 border border-cyan-400/45 hover:border-emerald-400 flex items-center justify-center cursor-pointer overflow-hidden shrink-0 transition shadow-inner">
                      {photoUrl ? (
                        <img src={photoUrl} alt="প্রোফাইল ছবি" className="w-full h-full object-cover" />
                      ) : (
                        <div className="flex flex-col items-center gap-1 text-cyan-200">
                          <Camera className="w-5 h-5 text-cyan-400" />
                          <span className="text-[10px] font-semibold">ছবি</span>
                        </div>
                      )}
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handlePhotoPick}
                        className="hidden"
                      />
                    </label>

                    <div className="flex-1 space-y-1.5 min-w-0">
                      <div className="relative">
                        <User className="w-4 h-4 text-cyan-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={name}
                          onChange={(e) => {
                            setName(e.target.value);
                            setProfileSaved(false);
                            setFormHintError('');
                          }}
                          placeholder="আপনার নাম লিখুন"
                          className="w-full h-11 pl-10 pr-3 rounded-xl bg-slate-900/85 border border-cyan-400/25 focus:border-cyan-400 text-sm text-white placeholder:text-slate-400 outline-none transition"
                        />
                      </div>
                      <p className="text-[11px] text-sky-200/80 pl-0.5 truncate">
                        নাম ও ছবি আপনার প্রোফাইলে প্রদর্শিত হবে
                      </p>
                    </div>
                  </div>

                  {/* Password Field + Required Warning Caption */}
                  <div className="space-y-1.5">
                    <div className="relative">
                      <Lock className="w-4 h-4 text-emerald-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => {
                          setPassword(e.target.value);
                          setProfileSaved(false);
                          setFormHintError('');
                        }}
                        placeholder="পাসওয়ার্ড লিখুন"
                        autoComplete="current-password"
                        className="w-full h-11 pl-10 pr-11 rounded-xl bg-slate-900/85 border border-emerald-400/25 focus:border-emerald-400 text-sm text-white placeholder:text-slate-400 outline-none transition"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? 'পাসওয়ার্ড লুকান' : 'পাসওয়ার্ড দেখুন'}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 w-9 h-9 rounded-lg flex items-center justify-center text-slate-300 hover:text-cyan-300 transition"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                    <p className="text-[11px] font-medium text-amber-300 pl-1">
                      পাসওয়ার্ডটি গোপন রাখুন
                    </p>
                  </div>

                  {/* Save Setup Button */}
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={handleSaveProfileSetup}
                      className={`w-full h-11 rounded-2xl border font-bold text-sm flex items-center justify-center gap-2 transition active:scale-[0.98] ${
                        profileSaved
                          ? 'bg-gradient-to-r from-emerald-500/30 to-teal-500/25 border-emerald-400/70 text-emerald-200 shadow-lg shadow-emerald-500/15'
                          : 'bg-gradient-to-r from-emerald-500/20 via-cyan-500/20 to-blue-500/20 hover:from-emerald-500/30 hover:to-blue-500/30 border-cyan-400/45 text-cyan-100'
                      }`}
                    >
                      <Check className={`w-4 h-4 shrink-0 ${profileSaved ? 'text-emerald-300' : 'text-cyan-300'}`} />
                      <span>{profileSaved ? 'তথ্য সেভ হয়েছে · এবার নিচে লগইন করুন' : 'সেভ করুন'}</span>
                    </button>

                    {formHintError && (
                      <p className="text-xs text-rose-300 text-center">{formHintError}</p>
                    )}

                    <div className="rounded-2xl bg-gradient-to-br from-amber-500/12 via-orange-500/10 to-rose-500/10 border border-amber-400/35 px-3.5 py-2.5 text-[11px] text-amber-100 leading-relaxed">
                      সতর্কতা: আপনি যে নাম, পাসওয়ার্ড এবং জিমেইল (Google অ্যাকাউন্ট) বা নাম্বার ব্যবহার করছেন, পরবর্তীতে ঠিক সেই একই তথ্য দিয়ে লগইন না করলে আপনার প্রোফাইল ও অ্যাপের সংরক্ষিত কোনো ডেটা ফিরে আসবে না। পাসওয়ার্ড অনেকের একরকম হতে পারে, কিন্তু নাম ও জিমেইল আলাদা থাকে।
                    </div>
                  </div>

                  {/* Mobile Number Field when Sign in with Number is active */}
                  <AnimatePresence>
                    {showNumberForm && (
                      <motion.div
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: 'auto' }}
                        exit={{ opacity: 0, height: 0 }}
                        className="overflow-hidden space-y-3"
                      >
                        <div className="relative">
                          <Phone className="w-4 h-4 text-sky-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="tel"
                            value={phone}
                            onChange={(e) => setPhone(e.target.value)}
                            placeholder="মোবাইল নাম্বার (যেমন: 017XXXXXXXX)"
                            autoComplete="tel"
                            className="w-full h-11 pl-10 pr-3 rounded-xl bg-slate-900/90 border border-[#4285F4]/55 focus:border-cyan-400 text-sm text-white placeholder:text-slate-400 outline-none transition"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={authLoading}
                          onClick={() => {
                            persistHint();
                            setActiveAction('number');
                            onNumberLogin({ phone, password, name, photoUrl });
                          }}
                          className="w-full h-12 rounded-2xl bg-gradient-to-r from-[#4285F4] via-cyan-500 to-emerald-500 text-white font-bold text-sm shadow-lg shadow-cyan-500/25 active:scale-[0.98] transition disabled:opacity-60"
                        >
                          {authLoading && activeAction === 'number' ? 'প্রবেশ করা হচ্ছে...' : 'নাম্বার দিয়ে প্রবেশ করুন'}
                        </button>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {/* Alternative Email/Password Login Form */}
                  <AnimatePresence>
                    {showEmailForm && onEmailLogin && (
                      <motion.div
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: 'auto' }}
                        exit={{ opacity: 0, height: 0 }}
                        className="overflow-hidden space-y-2.5"
                      >
                        <div className="flex items-center gap-1 rounded-xl bg-slate-900/90 border border-slate-700/70 p-1">
                          <button
                            type="button"
                            onClick={() => setEmailMode('login')}
                            className={`flex-1 h-8 rounded-lg text-xs font-semibold transition ${
                              emailMode === 'login'
                                ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/40'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            লগইন
                          </button>
                          <button
                            type="button"
                            onClick={() => setEmailMode('signup')}
                            className={`flex-1 h-8 rounded-lg text-xs font-semibold transition ${
                              emailMode === 'signup'
                                ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/40'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            নতুন অ্যাকাউন্ট
                          </button>
                        </div>

                        <div className="relative">
                          <Mail className="w-4 h-4 text-emerald-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="email"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            placeholder="আপনার ইমেইল (example@gmail.com)"
                            autoComplete="email"
                            className="w-full h-11 pl-10 pr-3 rounded-xl bg-slate-900/90 border border-emerald-400/45 focus:border-emerald-400 text-sm text-white placeholder:text-slate-400 outline-none transition"
                          />
                        </div>

                        <div className="relative">
                          <Lock className="w-4 h-4 text-cyan-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            type={showEmailPassword ? 'text' : 'password'}
                            value={emailPassword}
                            onChange={(e) => setEmailPassword(e.target.value)}
                            placeholder="ইমেইল পাসওয়ার্ড (কমপক্ষে ৬ অক্ষর)"
                            autoComplete={emailMode === 'signup' ? 'new-password' : 'current-password'}
                            className="w-full h-11 pl-10 pr-11 rounded-xl bg-slate-900/90 border border-cyan-400/45 focus:border-cyan-400 text-sm text-white placeholder:text-slate-400 outline-none transition"
                          />
                          <button
                            type="button"
                            onClick={() => setShowEmailPassword((v) => !v)}
                            aria-label={showEmailPassword ? 'পাসওয়ার্ড লুকান' : 'পাসওয়ার্ড দেখুন'}
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 w-9 h-9 rounded-lg flex items-center justify-center text-slate-300 hover:text-cyan-300 transition"
                          >
                            {showEmailPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>

                        <button
                          type="button"
                          disabled={authLoading}
                          onClick={() => {
                            persistHint();
                            setActiveAction('email');
                            const resolvedPass = emailPassword || password;
                            void onEmailLogin({
                              email,
                              password: resolvedPass,
                              name,
                              photoUrl,
                              mode: emailMode,
                            });
                          }}
                          className="w-full h-12 rounded-2xl bg-gradient-to-r from-emerald-500 via-teal-500 to-cyan-500 text-slate-950 font-bold text-sm shadow-lg shadow-emerald-500/20 active:scale-[0.98] transition disabled:opacity-60"
                        >
                          {authLoading && activeAction === 'email'
                            ? 'প্রবেশ করা হচ্ছে...'
                            : emailMode === 'signup'
                            ? 'ইমেইল দিয়ে অ্যাকাউন্ট তৈরি করুন'
                            : 'ইমেইল দিয়ে লগইন করুন'}
                        </button>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {authError && (
                    <div className="rounded-xl bg-rose-500/15 border border-rose-500/45 px-3.5 py-2.5 text-xs text-rose-200 space-y-2.5">
                      <p className="leading-relaxed">{authError}</p>
                      {!showEmailForm && !showNumberForm && (
                        <button
                          type="button"
                          disabled={authLoading}
                          onClick={() => {
                            persistHint();
                            setActiveAction('google');
                            void onGoogleLogin({ name, password, photoUrl });
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500/25 hover:bg-rose-500/35 border border-rose-400/50 px-3 py-1.5 text-xs font-bold text-white active:scale-[0.98] transition disabled:opacity-60"
                        >
                          <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                          <span>আবার চেষ্টা করুন</span>
                        </button>
                      )}
                      {unauthorizedDomain && (
                        <div className="rounded-lg bg-slate-950/90 border border-slate-800 p-2.5 space-y-2 text-[11px] text-slate-300">
                          <div className="flex items-center justify-between gap-2">
                            <code className="font-mono-num text-emerald-300 truncate">
                              {unauthorizedDomain}
                            </code>
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard?.writeText(unauthorizedDomain).then(() => {
                                  setCopiedDomain(true);
                                  window.setTimeout(() => setCopiedDomain(false), 2000);
                                }).catch(() => {});
                              }}
                              className="shrink-0 inline-flex items-center gap-1 rounded-md bg-emerald-500/15 border border-emerald-500/30 px-2 py-1 text-[10px] font-semibold text-emerald-300"
                            >
                              {copiedDomain ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                              <span>{copiedDomain ? 'কপি হয়েছে' : 'কপি'}</span>
                            </button>
                          </div>
                          <p className="text-slate-400 leading-relaxed">
                            Firebase Console → Authentication → Settings → Authorized domains এ এই ডোমেইনটি যোগ করলে পুনরায় আপডেট ছাড়াই Google লগইন চালু হবে।
                          </p>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Colorful Sign-In Action Stack */}
                  <div className="grid grid-cols-1 gap-2.5 pt-1">
                    <button
                      type="button"
                      disabled={authLoading}
                      onClick={() => {
                        persistHint();
                        setActiveAction('google');
                        void onGoogleLogin({ name, password, photoUrl });
                      }}
                      className="w-full h-12 rounded-2xl bg-gradient-to-r from-white via-sky-50 to-emerald-50 hover:from-slate-50 hover:to-cyan-50 text-slate-900 font-bold text-sm flex items-center justify-center gap-2.5 shadow-[0_10px_30px_rgba(66,133,244,0.28)] active:scale-[0.98] transition disabled:opacity-60"
                    >
                      {authLoading && activeAction === 'google' ? (
                        <Loader2 className="w-5 h-5 animate-spin text-emerald-600 shrink-0" />
                      ) : (
                        <GoogleMark className="w-5 h-5 shrink-0" />
                      )}
                      <span>
                        {authLoading && activeAction === 'google'
                          ? 'Google-এ নিয়ে যাওয়া হচ্ছে...'
                          : 'সাইন ইন উইথ গুগল'}
                      </span>
                    </button>

                    {onEmailLogin && (
                      <button
                        type="button"
                        disabled={authLoading}
                        onClick={() => {
                          setShowEmailForm((v) => {
                            const next = !v;
                            if (next && !emailPassword && password) {
                              setEmailPassword(password);
                            }
                            if (next) setShowNumberForm(false);
                            return next;
                          });
                        }}
                        className="w-full h-12 rounded-2xl bg-gradient-to-r from-emerald-600/20 via-teal-600/20 to-cyan-600/20 border border-emerald-400/45 hover:border-emerald-300/75 text-emerald-100 font-semibold text-sm flex items-center justify-center gap-2.5 shadow-md shadow-emerald-500/10 active:scale-[0.98] transition disabled:opacity-60"
                      >
                        <Mail className="w-4 h-4 text-emerald-300 shrink-0" />
                        <span>{showEmailForm ? 'ইমেইল বক্স লুকান' : 'ইমেইল ও পাসওয়ার্ড দিয়ে লগইন'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={authLoading}
                      onClick={() => {
                        setShowNumberForm((v) => {
                          const next = !v;
                          if (next) setShowEmailForm(false);
                          return next;
                        });
                      }}
                      className="w-full h-12 rounded-2xl bg-gradient-to-r from-blue-600/25 via-indigo-600/25 to-violet-600/25 border border-indigo-400/45 hover:border-cyan-400/70 text-indigo-100 font-semibold text-sm flex items-center justify-center gap-2.5 shadow-md shadow-indigo-500/15 active:scale-[0.98] transition"
                    >
                      <Phone className="w-4 h-4 text-cyan-400 shrink-0" />
                      <span>{showNumberForm ? 'নাম্বার বক্স লুকান' : 'সাইন ইন উইথ নাম্বার'}</span>
                    </button>

                    {onOpenReportModal && (
                      <button
                        type="button"
                        onClick={() => {
                          persistHint();
                          onOpenReportModal();
                        }}
                        className="w-full h-11 rounded-2xl bg-gradient-to-r from-amber-500/18 via-orange-500/15 to-rose-500/18 border border-amber-400/40 hover:border-amber-300/70 text-amber-200 font-semibold text-xs flex items-center justify-center gap-2 active:scale-[0.98] transition"
                      >
                        <AlertTriangle className="w-4 h-4 text-[#FBBC05] shrink-0" />
                        <span>অ্যাপের সমস্যা সম্পর্কে এডমিনকে জানান</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </motion.div>
      </div>
    </div>
  );
};
