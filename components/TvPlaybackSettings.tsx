import React, { useState } from 'react';
import { Icons } from './Icon';
import { getNetworkCachingMs, NETWORK_CACHING_KEY } from '../services/inAppPlayer';

const BUFFER_OPTIONS = [
    { ms: 1500, label: '1,5 s' },
    { ms: 3000, label: '3 s (recommandé)' },
    { ms: 6000, label: '6 s' },
    { ms: 10000, label: '10 s' },
];

export const TvPlaybackSettings: React.FC = () => {
    const [cachingMs, setCachingMs] = useState<number>(() => getNetworkCachingMs());

    const handleSelect = (ms: number) => {
        setCachingMs(ms);
        try {
            localStorage.setItem(NETWORK_CACHING_KEY, String(ms));
        } catch {
            // Ignore storage errors
        }
    };

    return (
        <div className="bg-brand-800 rounded-xl p-6 shadow-lg border border-white/5">
            <label className="flex items-center text-lg font-semibold text-white mb-4">
                <Icons.Play className="mr-2 text-brand-accent" size={20} />
                Lecteur intégré (LibVLC)
            </label>
            <p className="text-sm text-gray-300 font-medium mb-3">Mémoire tampon réseau</p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {BUFFER_OPTIONS.map((opt) => {
                    const active = cachingMs === opt.ms;
                    return (
                        <button
                            key={opt.ms}
                            type="button"
                            onClick={() => handleSelect(opt.ms)}
                            className={`px-3 py-3 rounded-xl text-xs font-bold border transition-all ${
                                active
                                    ? 'bg-brand-accent text-black border-brand-accent shadow-md'
                                    : 'bg-brand-900 text-gray-300 border-white/10 hover:border-white/30 hover:text-white'
                            }`}
                        >
                            {opt.label}
                        </button>
                    );
                })}
            </div>
            <p className="text-xs text-gray-400 mt-3">
                Augmentez si la lecture se coupe souvent (Wi-Fi faible, fichiers 4K).
            </p>
        </div>
    );
};
