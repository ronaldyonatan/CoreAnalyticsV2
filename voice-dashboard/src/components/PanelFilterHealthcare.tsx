import { useState, useRef, useEffect } from 'react';

interface HealthcareItem {
  healthcareID: string;
  healthcareName: string;
}

interface DailyFilterHealthcareProps {
  healthcareList: HealthcareItem[];
  selectedId: string;
  onSelect: (id: string) => void;
}

export default function DailyFilterHealthcare({
  healthcareList,
  selectedId,
  onSelect
}: DailyFilterHealthcareProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const dropdownRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const choose = (value: string) => {
    onSelect(value);
    setSearchTerm('');
    setIsOpen(false);
    triggerRef.current?.focus({preventScroll: true});
  };

  const selectedName = selectedId === ''
    ? '-- SELECT HEALTHCARE CLINIC --'
    : (healthcareList.find(hc => hc.healthcareID === selectedId)?.healthcareName || selectedId);

  // Filter list berdasarkan ketikan pencarian user
  const filteredList = healthcareList.filter(hc =>
    hc.healthcareName.toLowerCase().includes(searchTerm.toLowerCase())
  );

  // Tutup dropdown jika klik di luar area
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  return (
    <div className="relative" ref={dropdownRef}
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setIsOpen(false);
      }}
      onKeyDown={event => {
        if (isOpen && event.key === 'Escape') {
          event.stopPropagation();
          event.preventDefault();
          setIsOpen(false);
          triggerRef.current?.focus();
        }
      }}>
      {/* TOMBOL UTAMA DROPDOWN */}
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={isOpen}
        onClick={() => setIsOpen(!isOpen)}
        className="daily-themed-control border rounded-lg px-3 py-1 text-xs sm:text-sm font-extrabold uppercase tracking-wider cursor-pointer shadow-inner flex items-center justify-between gap-4 w-full min-w-[240px] ds-clinic-daily-control"
      >
        <span className="truncate">{selectedName}</span>
        <svg className={`w-4 h-4 ds-clinic-daily-glyph transition-transform ${isOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {/* KOTAK MENU PENCARIAN & LIST */}
      {isOpen && (
        <div className="daily-themed-popover absolute left-0 mt-1 w-full border rounded-lg shadow-2xl z-50 p-1.5 backdrop-blur-md ds-clinic-daily-popover" >
          {/* INPUT KOTAK PENCARIAN */}
          <div className="p-1 pb-2 border-b border-[#2587C8]/30">
            <input
              type="text"
              placeholder="Cari klinik..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter' && filteredList.length === 1 && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  choose(filteredList[0].healthcareID);
                }
              }}
              autoFocus
              className="daily-themed-input w-full border rounded px-2 py-1 text-xs focus:outline-none ds-clinic-daily-input"
            />
          </div>

          {/* PILIHAN DEFAULT / RESET */}
          <button
            type="button"
            onClick={() => choose('')}
            className="block w-full text-left px-3 py-1.5 text-xs rounded cursor-pointer transition-colors mt-1 ds-clinic-daily-reset"
          >
            -- SELECT HEALTHCARE CLINIC --
          </button>

          {/* DAFTAR KLINIK HASIL FILTER */}
          <div className="max-h-48 overflow-y-auto custom-scrollbar space-y-0.5 mt-1">
            {filteredList.length > 0 ? (
              filteredList.map((h) => (
                <button
                  type="button"
                  key={h.healthcareID}
                  onClick={() => choose(h.healthcareID)}
                  className={`block w-full text-left px-3 py-1.5 text-xs rounded cursor-pointer transition-colors ds-clinic-daily-option ${selectedId === h.healthcareID ? 'ds-clinic-daily-option--selected' : ''}`}
                >
                  {h.healthcareName}
                </button>
              ))
            ) : (
              <div className="px-3 py-2 text-xs text-center italic ds-clinic-empty">
                Klinik tidak ditemukan
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
