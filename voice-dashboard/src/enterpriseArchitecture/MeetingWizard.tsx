import { inPtWorkspace, ptAllowed } from '../marketing/organizationTransport';
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { enabled as decksEnabled } from '../presentation/decks';
import { projectRecordDate, type ProjectRecord } from './projectRecords';
import './meeting-wizard.css';

const steps = ['Jadwal', 'Peserta', 'Presentasi', 'Notulen', 'Tinjau'];
export const reviewStep = steps.length - 1;

function MeetingReview({ meeting, editing }: { meeting: ProjectRecord; editing: boolean }) {
  const deck = decksEnabled && ptAllowed('Meeting Presentation') && meeting.presentationDeck;
  const manual = meeting.presentationText?.trim() || /<img\b/i.test(meeting.presentationHtml || '');
  const guests = meeting.invitees ?? [];
  return <div className="ea-meeting-review">
    <h3>{meeting.title}</h3>
    <p>{projectRecordDate(meeting.date)} · {meeting.startTime}–{meeting.endTime} WIB · {meeting.category} · {meeting.status}</p>
    <dl>
      <div><dt>PIC</dt><dd>{meeting.owner || 'Belum ditentukan'}</dd></div>
      <div><dt>Ruang meeting</dt><dd>{meeting.room || 'Belum ditentukan'}</dd></div>
      {meeting.meetingUrl && <div><dt>Link online meeting</dt><dd>{meeting.meetingUrl}</dd></div>}
      <div><dt>Presentasi</dt><dd>{deck ? deck.name + ' · v' + deck.version : manual ? 'Materi manual' : 'Tanpa presentasi'}</dd></div>
      <div><dt>Notulen</dt><dd>{meeting.actionItems?.length || 0} poin</dd></div>
    </dl>
    <h4>Peserta undangan · {guests.length}</h4>
    {meeting.participants && <p>{meeting.participants}</p>}
    <p>{inPtWorkspace() && !meeting.inviteOnCreate ? 'Peserta hanya dicatat. Email tidak dikirim.' : editing ? 'Perubahan tidak mengirim ulang undangan secara otomatis.' : guests.length
      ? 'Setelah disimpan, peserta berikut akan menerima undangan kalender melalui email.'
      : 'Tidak ada undangan yang akan dikirim.'}</p>
    {!!guests.length && <ul>{guests.map(g => <li key={g.email}><strong>{g.name}</strong> · {g.email}</li>)}</ul>}
  </div>;
}

type Props = {
  step: number; navigate: (step: number) => void; onCancel: () => void;
  error: string; review?: ProjectRecord; editing: boolean;
  details: ReactNode; participants: ReactNode; material: ReactNode; minutes: ReactNode;
};

export function MeetingWizard({step, navigate, onCancel, error, review, editing, details, participants, material, minutes}: Props) {
  const content = useRef<HTMLDivElement>(null);
  const previous = useRef(step);
  useLayoutEffect(() => {
    if (previous.current === step) return;
    previous.current = step;
    content.current!.scrollTop = 0;
    content.current!.focus({preventScroll:true});
  }, [step]);
  return <>
    <nav className="ea-wizard-steps" aria-label="Langkah pengisian meeting">
      {steps.map((name,i) => <button key={name} type="button" aria-current={step === i ? 'step' : undefined}
        className={i < step ? 'is-past' : ''} onClick={() => navigate(i)}>
        <b>{i+1}</b><span>{name}</span>
      </button>)}
    </nav>
    {/* Keep the editor and uncontrolled fields mounted when changing steps. */}
    <div ref={content} className="ea-meeting-pages" tabIndex={-1} role="group" aria-label={steps[step]}>
      <div className="ea-meeting-page ea-meeting-schedule" hidden={step !== 0}>{details}</div>
      <div className="ea-meeting-page" hidden={step !== 1}>{participants}</div>
      <div className="ea-meeting-page" hidden={step !== 2}>{material}</div>
      <div className="ea-meeting-page" hidden={step !== 3}>{minutes}</div>
      {step === reviewStep && review && <MeetingReview meeting={review} editing={editing}/>}
    </div>
    <footer className="ea-meeting-wizard-footer">
      {error && <p role="alert" className="ea-pm-form-error">{error}</p>}
      <button type="button" onClick={onCancel}>Batal</button>
      <span role="status">Langkah {step + 1} dari {steps.length}</span>
      {step > 0 && <button type="button" onClick={() => navigate(step-1)}>Sebelumnya</button>}
      <button type="submit" key={step} className="ea-primary">
        {step === reviewStep ? 'Simpan meeting' : step === reviewStep-1 ? 'Tinjau meeting →' : 'Berikutnya →'}
      </button>
    </footer>
  </>;
}
