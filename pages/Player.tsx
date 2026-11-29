import React, { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Icons } from '../components/Icon';
import { VideoPlayer } from '../components/VideoPlayer';
import { TMDBService } from '../services/tmdb';
import { WatchHistoryService } from '../services/watchHistory';
import { StreamFlowPlayer, isNativeApp } from '../services/nativePlayer';
import { playInApp, PlaylistEntry } from '../services/inAppPlayer';
import { checkTranscoderHealth } from '../services/streamRemux';
import { checkBrowserCompat } from '../utils/browserCompat';
import { downloadVlcM3u, isDebridStreamUrl } from '../utils/vlcLauncher';

export const Player: React.FC = () => {
    const { state } = useLocation();
    const navigate = useNavigate();
    const [copied, setCopied] = useState(false);
    const [vlcMissing, setVlcMissing] = useState(false);
    const [openingVlc, setOpeningVlc] = useState(false);
    const [openingInApp, setOpeningInApp] = useState(false);
    const [nativeError, setNativeError] = useState<string | null>(null);
    const [showWebPlayer, setShowWebPlayer] = useState(false);
    const [transcoderReady, setTranscoderReady] = useState(false);

    const streamUrl = state?.streamUrl;
    const filename = state?.filename || 'Vidéo';
    const tmdbData = state?.tmdbData;
    const magnetId = state?.magnetId;
    const fileIndex = state?.fileIndex;
    const initialTime: number = state?.initialTime || 0;
    const playlist: PlaylistEntry[] | undefined = state?.playlist;
    const playlistIndex: number = state?.playlistIndex ?? 0;
    const apiKey: string = (
        state?.apiKey ||
        localStorage.getItem('ad_apikey') ||
        localStorage.getItem('ad_api_key') ||
        ''
    ).trim();
    const native = isNativeApp();
    const compat = useMemo(() => (native ? null : checkBrowserCompat(filename)), [filename, native]);
    const isDebridUrl = useMemo(() => isDebridStreamUrl(streamUrl), [streamUrl]);

    useEffect(() => {
        if (native || !isDebridUrl) {
            setTranscoderReady(false);
            return;
        }
        const ac = new AbortController();
        checkTranscoderHealth(ac.signal).then((ok) => {
            if (!ac.signal.aborted) {
                setTranscoderReady(ok);
            }
        });
        return () => ac.abort();
    }, [isDebridUrl, native]);

    // Redirection si aucun flux
    if (!streamUrl) {
        return (
            <div className="min-h-screen bg-brand-900 flex flex-col items-center justify-center p-6 text-center tv-safe">
                <Icons.AlertCircle size={64} className="text-red-500 mb-4" />
                <h2 className="text-xl font-bold">Erreur de flux</h2>
                <p className="text-gray-400 mb-6">Aucun lien de streaming n'a été trouvé.</p>
                <button onClick={() => navigate('/')} data-tv-autofocus="" className="btn-glass px-6 py-2">Retour à l'accueil</button>
            </div>
        );
    }

    // Native in-app LibVLC player with playlist and progress sync
    const openInAppPlayer = async () => {
        setNativeError(null);
        setOpeningInApp(true);
        try {
            const entries: PlaylistEntry[] =
                playlist && playlist.length > 0
                    ? playlist
                    : [
                          {
                              filename,
                              link: '',
                              magnetId: magnetId ?? 0,
                              fileIndex: fileIndex ?? 0,
                              tmdbData,
                          },
                      ];
            const startIdx = playlist && playlist.length > 0 ? playlistIndex : 0;
            await playInApp(entries, startIdx, apiKey, {
                url: streamUrl.trim(),
                startPositionMs: Math.round(initialTime * 1000),
            });
        } catch (err: any) {
            setNativeError(err?.message || 'Impossible de lancer le lecteur intégré.');
        } finally {
            setOpeningInApp(false);
        }
    };

    // Native VLC launch on Android TV / Capacitor with resume + history sync
    const openVlcNative = async () => {
        setVlcMissing(false);
        setNativeError(null);
        setOpeningVlc(true);
        const startedAt = Date.now();
        try {
            const result = await StreamFlowPlayer.openInVlc({
                url: streamUrl.trim(),
                title: filename,
                positionMs: Math.round(initialTime * 1000),
            });
            if (result && result.positionMs < 0) {
                return;
            }
            if (result && result.durationMs === 0 && Date.now() - startedAt < 5000) {
                setNativeError(
                    "VLC s'est fermé immédiatement : le lien a peut-être expiré ou le format n'est pas pris en charge. Réessayez ou relancez depuis la fiche."
                );
                return;
            }
            if (
                result &&
                result.durationMs > 0 &&
                magnetId !== undefined &&
                fileIndex !== undefined
            ) {
                await WatchHistoryService.saveProgress(
                    magnetId,
                    fileIndex,
                    filename,
                    result.positionMs / 1000,
                    result.durationMs / 1000,
                    tmdbData
                );
            }
        } catch (err: any) {
            if (err?.code === 'VLC_NOT_INSTALLED' || String(err?.message || '').includes('VLC_NOT_INSTALLED')) {
                setVlcMissing(true);
            } else {
                setNativeError(err?.message || 'Impossible de lancer VLC.');
            }
        } finally {
            setOpeningVlc(false);
        }
    };

    const handleInstallVlc = async () => {
        try {
            await StreamFlowPlayer.openPlayStore({ packageName: 'org.videolan.vlc' });
        } catch (err: any) {
            setNativeError(err?.message || "Impossible d'ouvrir le Play Store.");
        }
    };

    // Lien Intent VLC Android (Recommandé sur navigateur web mobile)
    const openVlcAndroid = () => {
        const cleanUrl = streamUrl.trim();
        const intentUrl = `intent:${cleanUrl}#Intent;action=android.intent.action.VIEW;type=video/*;package=org.videolan.vlc;S.title=${encodeURIComponent(filename)};end`;
        window.location.href = intentUrl;
    };

    // Playlist .m3u pour VLC Desktop (Windows / Mac / Linux)
    const openVlcDesktop = () => {
        downloadVlcM3u(streamUrl, filename);
    };

    // Copie de lien avec support HTTP (Contextes non sécurisés)
    const copyToClipboard = () => {
        try {
            navigator.clipboard.writeText(streamUrl);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch (err) {
            const textArea = document.createElement("textarea");
            textArea.value = streamUrl;
            document.body.appendChild(textArea);
            textArea.select();
            try {
                document.execCommand('copy');
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
            } catch (e) {
                console.error("Copie manuelle échouée", e);
            }
            document.body.removeChild(textArea);
        }
    };

    const posterUrl = TMDBService.getImageUrl(tmdbData?.backdrop_path || tmdbData?.poster_path, 'w1280');

    return (
        <div className="fixed inset-0 bg-brand-900 z-[100] flex flex-col overflow-hidden animate-fade-in tv-safe">
            {/* Arrière-plan flouté premium */}
            <div className="absolute inset-0 z-0">
                {posterUrl ? (
                    <img src={posterUrl} className="w-full h-full object-cover opacity-15 blur-2xl scale-110" alt="" />
                ) : (
                    <div className="w-full h-full bg-gradient-to-br from-brand-900 to-black"></div>
                )}
                <div className="absolute inset-0 bg-black/45"></div>
            </div>

            {/* Header */}
            <div className="relative z-10 p-6 flex items-center justify-between">
                <button 
                    onClick={() => navigate(-1)}
                    className="bg-white/5 hover:bg-white/15 text-white backdrop-blur-md p-3.5 rounded-2xl active:scale-95 transition-all shadow-md"
                >
                    <Icons.ChevronLeft size={24} />
                </button>
                <h1 className="text-gray-400 font-bold uppercase tracking-wider text-[10px]">
                    Lancer le Streaming
                </h1>
                <div className="w-12 h-12"></div> {/* Espaceur */}
            </div>

            {/* Contenu principal */}
            <div className="relative z-10 flex-1 flex flex-col items-center justify-center px-6 pb-12 overflow-y-auto">
                <div className="w-full max-w-lg space-y-6">
                    
                    {/* Carte du média */}
                    <div className="bg-brand-800/40 backdrop-blur-xl border border-white/10 rounded-3xl p-6 shadow-2xl text-center">
                        <div className="w-16 h-16 bg-brand-accent/15 rounded-2xl flex items-center justify-center mx-auto mb-4">
                            <Icons.Play size={32} className="text-brand-accent ml-0.5" fill="currentColor" />
                        </div>
                        <h2 className="text-white text-base md:text-lg font-bold mb-1 line-clamp-2 leading-tight">
                            {filename}
                        </h2>
                        <p className="text-text-secondary text-xs">
                            {native && initialTime > 0
                                ? `Reprise disponible à ${Math.floor(initialTime / 60)}m ${Math.floor(initialTime % 60)}s`
                                : 'Sélectionnez le mode de lecture pour ce fichier'}
                        </p>
                    </div>

                    {native && playlist && playlist.length > 1 && (
                        <p className="text-center text-xs text-brand-accent font-semibold">
                            Lecture intégrée : enchaînement automatique de {playlist.length} fichiers
                        </p>
                    )}

                    {vlcMissing && (
                        <div className="bg-red-500/10 border border-red-500/40 rounded-2xl p-5 text-center space-y-4">
                            <p className="text-sm font-bold text-white">VLC n&apos;est pas installé sur cet appareil</p>
                            <p className="text-xs text-text-secondary">
                                Installez VLC depuis le Google Play Store pour lire ce fichier vidéo.
                            </p>
                            <button
                                onClick={handleInstallVlc}
                                data-tv-autofocus=""
                                autoFocus
                                className="w-full flex items-center justify-center py-3.5 bg-brand-accent hover:bg-amber-400 text-black rounded-2xl font-bold text-sm shadow-lg transition-all"
                            >
                                <Icons.Download size={18} className="mr-2" />
                                Installer VLC (Play Store)
                            </button>
                        </div>
                    )}

                    {nativeError && (
                        <div className="bg-red-500/10 border border-red-500/40 text-red-200 p-4 rounded-2xl text-xs text-center">
                            {nativeError}
                        </div>
                    )}

                    {/* Actions de lecture */}
                    <div className="space-y-3">
                        {native ? (
                            <>
                                <button
                                    onClick={openInAppPlayer}
                                    disabled={openingInApp}
                                    data-tv-autofocus=""
                                    autoFocus
                                    className="w-full flex items-center justify-center py-4 bg-brand-accent hover:bg-amber-400 text-black rounded-2xl font-bold text-base shadow-xl transition-all active:scale-[0.98] disabled:opacity-60"
                                >
                                    {openingInApp ? (
                                        <Icons.RefreshCw size={20} className="mr-2 animate-spin" />
                                    ) : (
                                        <Icons.Play size={20} className="mr-2" fill="currentColor" />
                                    )}
                                    {openingInApp ? 'Ouverture du lecteur...' : 'Lire'}
                                </button>
                                <button
                                    onClick={openVlcNative}
                                    disabled={openingVlc}
                                    className="w-full flex items-center justify-center py-3 bg-brand-800/60 hover:bg-brand-800 text-white rounded-xl font-bold text-xs border border-white/10 transition-all active:scale-[0.98] disabled:opacity-60"
                                >
                                    {openingVlc ? (
                                        <Icons.RefreshCw size={16} className="mr-2 animate-spin" />
                                    ) : (
                                        <Icons.ExternalLink size={16} className="mr-2" />
                                    )}
                                    {openingVlc ? 'Ouverture de VLC...' : 'Lire dans VLC'}
                                </button>
                            </>
                        ) : (
                            <>
                                <button
                                    onClick={() => setShowWebPlayer(true)}
                                    className="w-full flex items-center justify-center py-4 bg-brand-accent hover:bg-amber-400 text-black rounded-2xl font-bold text-base shadow-xl transition-all active:scale-[0.98]"
                                >
                                    <Icons.Play size={20} className="mr-2" fill="currentColor" />
                                    Lire dans le navigateur
                                </button>

                                {compat && compat.level !== 'ok' && (
                                    transcoderReady && isDebridUrl ? (
                                        <div className="rounded-2xl p-4 text-xs border bg-emerald-500/10 border-emerald-500/40 text-emerald-200 space-y-1.5">
                                            <div className="flex items-center gap-2 font-bold">
                                                <Icons.CheckCircle size={15} className="shrink-0 text-emerald-400" />
                                                <span>Audio &amp; vidéo compatibles automatiquement</span>
                                            </div>
                                            <p className="text-[11px] opacity-90">
                                                La conversion à la volée (AC-3, E-AC-3, DTS, TrueHD, HEVC → AAC / H.264) est active pour lire ce fichier avec le son dans votre navigateur.
                                            </p>
                                        </div>
                                    ) : (
                                        <div
                                            className={`rounded-2xl p-4 text-xs border space-y-1.5 ${
                                                compat.level === 'unsupported'
                                                    ? 'bg-red-500/10 border-red-500/40 text-red-200'
                                                    : 'bg-amber-500/10 border-amber-500/40 text-amber-200'
                                            }`}
                                        >
                                            <div className="flex items-center gap-2 font-bold">
                                                <Icons.AlertCircle size={15} className="shrink-0" />
                                                <span>Compatibilité navigateur limitée</span>
                                            </div>
                                            <ul className="list-disc list-inside space-y-0.5 text-[11px] opacity-90">
                                                {compat.reasons.map((reason, idx) => (
                                                    <li key={idx}>{reason}</li>
                                                ))}
                                            </ul>
                                            <p className="text-[11px] opacity-80">
                                                Si la lecture échoue, utilisez VLC ou copiez le lien ci-dessous.
                                            </p>
                                        </div>
                                    )
                                )}

                                <button
                                    onClick={openVlcAndroid}
                                    className="w-full flex items-center justify-center py-3 bg-brand-800/60 hover:bg-brand-800 text-white rounded-xl font-bold text-xs border border-white/10 transition-all active:scale-[0.98]"
                                >
                                    <Icons.ExternalLink size={16} className="mr-2" />
                                    Ouvrir avec VLC (Android)
                                </button>
                            </>
                        )}

                        <div className={native ? 'grid grid-cols-1 gap-3' : 'grid grid-cols-1 sm:grid-cols-2 gap-3'}>
                            {!native && (
                                <button
                                    onClick={openVlcDesktop}
                                    className="flex items-center justify-center py-3 bg-brand-800/60 hover:bg-brand-800 text-white rounded-xl font-bold border border-white/10 transition-all active:scale-[0.98] text-xs"
                                >
                                    <Icons.Play size={16} className="mr-2" />
                                    Ouvrir dans VLC (.m3u)
                                </button>
                            )}

                            <button
                                onClick={copyToClipboard}
                                className={`flex items-center justify-center py-3 rounded-xl font-bold transition-all active:scale-[0.98] border text-xs ${
                                    copied
                                        ? 'bg-green-600 text-white border-green-500/40'
                                        : 'bg-brand-800/60 border-white/10 text-white hover:bg-brand-800'
                                }`}
                            >
                                {copied ? <Icons.CheckCircle size={16} className="mr-2" /> : <Icons.Copy size={16} className="mr-2" />}
                                {copied ? 'Lien copié !' : 'Copier le lien direct'}
                            </button>
                        </div>

                        {!native && (
                            <a
                                href={streamUrl}
                                download
                                className="w-full flex items-center justify-center py-3 bg-brand-800/60 hover:bg-brand-800 text-text-secondary rounded-xl font-bold border border-white/10 transition-all active:scale-[0.98] text-xs"
                            >
                                <Icons.Download size={16} className="mr-2" />
                                Télécharger le fichier direct
                            </a>
                        )}
                    </div>

                    {/* Aide en cas de lecteur manquant (web uniquement) */}
                    {!native && (
                        <div className="bg-white/5 border border-white/5 rounded-2xl p-4 text-center">
                            <p className="text-[10px] font-bold text-text-secondary uppercase tracking-wider mb-2.5">
                                Si VLC n'est pas encore installé sur votre appareil :
                            </p>
                            <div className="flex flex-col sm:flex-row items-center justify-center gap-3 text-xs font-semibold">
                                <a 
                                    href="https://play.google.com/store/apps/details?id=org.videolan.vlc" 
                                    target="_blank" 
                                    rel="noopener noreferrer"
                                    className="text-brand-accent hover:underline flex items-center"
                                >
                                    <Icons.Download size={12} className="mr-1" /> Google Play Store (Android)
                                </a>
                                <span className="hidden sm:inline text-white/20">|</span>
                                <a 
                                    href="https://www.videolan.org/vlc/" 
                                    target="_blank" 
                                    rel="noopener noreferrer"
                                    className="text-brand-accent hover:underline flex items-center"
                                >
                                    <Icons.ExternalLink size={12} className="mr-1" /> Site officiel (Windows / Mac)
                                </a>
                            </div>
                        </div>
                    )}

                </div>
            </div>

            {!native && showWebPlayer && (
                <VideoPlayer
                    streamUrl={streamUrl}
                    filename={filename}
                    magnetId={magnetId}
                    fileIndex={fileIndex}
                    initialTime={initialTime}
                    playlist={playlist}
                    playlistIndex={playlistIndex}
                    apiKey={apiKey}
                    tmdbData={tmdbData}
                    onClose={() => setShowWebPlayer(false)}
                />
            )}
        </div>
    );
};
