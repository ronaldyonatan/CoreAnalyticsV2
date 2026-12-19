export type ProjectRecordKind = 'meeting' | 'document' | 'governance';
export type MeetingAction = { id: string; description: string; picUserId: string; picName: string; division: string; startDate: string; dueDate: string; status: 'pending' | 'approved'; approvedAt?: string; approvedBy?: string; taskId?: string };
export type ProjectRecord = {
  id: string;
  kind: ProjectRecordKind;
  title: string;
  category: string;
  date: string;
  owner: string;
  status: string;
  notes: string;
  followUp?: string;
  participants?: string;
  invitees?: { id?: string; name: string; email: string }[];
  responses?: Record<string, 'accepted' | 'tentative' | 'declined'>;
  inviteOnCreate?: boolean;
  ownerUserId?: string;
  startTime?: string;
  endTime?: string;
  room?: string;
  meetingUrl?: string;
  actionItems?: MeetingAction[];
  presentationText?: string;
  presentationHtml?: string;
  presentationDeck?: import('../presentation/decks').DeckRef;
  version?: string;
  url?: string;
};

export type ProjectWorkspaceData = {
  summary: string;
  records: ProjectRecord[];
  team?: ProjectTeamMember[];
  supportImported?: boolean;
  customFields?: ProjectCustomField[];
};

export type ProjectCustomField = { id: string; name: string; type: 'text' | 'number' | 'date' | 'select' | 'checkbox' | 'url'; options?: string[]; archived?: boolean };
export type ProjectTeamMember = { id: string; name: string; role: string; division: string; reportsTo?: string; userId?: string };

export const emptyProjectWorkspace: ProjectWorkspaceData = { summary: '', records: [] };

export const projectRecordTypes = {
  meeting: {
    title: 'Meeting & Updates', add: 'Tambah meeting / update',
    categories: ['Kickoff', 'Meeting rutin', 'Sosialisasi', 'Implementasi', 'Evaluasi', 'Update progres'],
    statuses: ['Terjadwal', 'Selesai'], empty: 'Belum ada meeting atau update proyek.',
  },
  document: {
    title: 'Dokumen', add: 'Tambah dokumen',
    categories: ['User Requirement', 'Desain teknis', 'UAT', 'SOP / Panduan', 'Berita acara', 'Lainnya'],
    statuses: ['Draft', 'Dalam review', 'Disetujui'], empty: 'Belum ada dokumen proyek.',
  },
  governance: {
    title: 'Risiko & Keputusan', add: 'Tambah risiko / keputusan',
    categories: ['Risiko', 'Kendala', 'Keputusan'],
    statuses: ['Terbuka', 'Dalam tindak lanjut', 'Ditutup'], empty: 'Belum ada risiko, kendala, atau keputusan tercatat.',
  },
} satisfies Record<ProjectRecordKind, { title: string; add: string; categories: string[]; statuses: string[]; empty: string }>;

const recordDateFormat = new Intl.DateTimeFormat('id-ID', {
  dateStyle: 'medium', timeZone: 'UTC',
});
export const projectRecordDate = (date: string) => recordDateFormat.format(new Date(`${date}T00:00:00Z`));

export function documentLink(value?: string) {
  if (!value) return '';
  try {
    const parsed = new URL(value);
    return ['https:', 'http:'].includes(parsed.protocol) ? parsed.href : '';
  } catch {
    return '';
  }
}
