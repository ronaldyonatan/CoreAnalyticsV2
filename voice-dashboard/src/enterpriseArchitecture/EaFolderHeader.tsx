import VoiceCommandToggle from '../components/VoiceCommandToggle';
import './ea-folder-header.css';

export function EaFolderHeader({ title, titleId, context, onClose, closeLabel = 'Tutup' }: {
  title: string; titleId?: string; context?: string; onClose: () => void; closeLabel?: string;
}) {
  return <header className="ea-folder-header">
    <div className="ea-folder-tab">
      <span className="ea-folder-glyph" aria-hidden="true">◇</span>
      <h2 id={titleId} title={context ? `${title} · ${context}` : title}>{title}{context && <span> · {context}</span>}</h2>
      <span className="ea-folder-voice"><VoiceCommandToggle /></span>
      <button type="button" className="ea-folder-close" aria-label={closeLabel} onClick={onClose}>×</button>
    </div>
  </header>;
}
