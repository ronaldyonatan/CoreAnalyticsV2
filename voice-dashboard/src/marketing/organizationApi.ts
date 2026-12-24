import {dedicated,tenantSlug,tenantRoot,tenantHeaders,internal,endInternalSession,loginUrl} from './dedicated';
export type Member = { id: string; email: string; name: string };
export type OrgMember = Member & {role:string;enabled:boolean;internal?:boolean;temporary?:boolean;readOnly?:boolean};
export type AccessGroup = {id:string;name:string;revision:number;routes:string[];members:string[];readOnly?:boolean};
export type Invitation = { email: string; role: string; group?:string|null };
export type Quota = {plan:string;seats:number;members:number;gib:number;bytes:number|null;blockedJobs:number;measuredAt:string|null};
type Organization = { slug: string; name: string; role: string };
export type Profile = {
  user: Member;
  internalAdmin?:boolean;
  bound?:boolean;
  domainProof?:{domain:string;token:string;verified:boolean};
  passwordChange?:boolean;
  temporaryCredential?:{email:string;password:string};
  organizations: Organization[];
  pending: string[];
  issued: {email: string; code: string}[];
  active: null | Organization & {
    domains?:{name:string;primary:boolean;verified:boolean}[];
    quota?:Quota;
    nativeStudio?:boolean;
    studioState?:'queued'|'building'|'retry'|'ready';
    storage?: { mode:'shared_schema'|'dedicated_database'; database:string; schema:string; version:number; ready:boolean } | null;
    logo?: string;
    settings: Record<string,string>;
    modules: string[];
    menu: Record<string,string[]>;
    groups?: AccessGroup[];
    members?: OrgMember[];
    count: number;
    requests: Member[];
    invitations: Invitation[];
  };
};
export type Action = 'domain-start'|'domain-verify'|'create-user'|'activate'|'set-password'|'register'|'login'|'logout'|'session'|'switch'|'request'|'join'|'create'|'approve'|'reject'|'invite'|'revoke'|'member'|'save-group'|'delete-group';
export type Run = (action: Action, data?: Record<string,unknown>) => Promise<boolean>;

const messages:Record<string,[string,string]> = {
  SESSION_CONFLICT:['Sign out of the main account first.','Keluar dari akun utama dahulu.'],
  LOGIN_FAILED:['Check your email and password or try again later.','Periksa email dan sandi atau coba lagi nanti.'],
  DOMAIN_INVALID:['Use a valid domain without @.','Masukkan domain yang valid tanpa @.'],
  DOMAIN_MISMATCH:['Use an approved email domain for this organization.','Gunakan domain email yang disetujui untuk organisasi ini.'],
  DOMAIN_REQUIRED:['Verify the domain before creating an organization. Codes expire after 24 hours.','Verifikasi domain sebelum membuat organisasi. Kode berlaku 24 jam.'],
  DOMAIN_TAKEN:['This domain is unavailable. Request access to your existing organization.','Domain tidak tersedia. Minta akses ke organisasi yang sudah ada.'],
  DNS_PENDING:['TXT record not found or incorrect. Check the name and value, then try again.','Catatan TXT belum ditemukan atau tidak cocok. Periksa nama dan nilainya lalu coba lagi.'],
  DNS_UNAVAILABLE:['Cannot check DNS right now. Try again later.','DNS belum bisa diperiksa. Coba lagi nanti.'],
  PT_BOUND:['This account is already linked to one organization.','Akun ini sudah terikat ke satu organisasi.'],
  ACCOUNT_EXISTS:['Account already exists. No password was changed.','Akun sudah terdaftar. Sandi tetap sama.'],
  GROUP_INVALID:['This group is unavailable. Refresh and select an active group.','Grup tidak tersedia. Muat ulang dan pilih grup aktif.'],
  RECIPIENT:['This account cannot be added to this organization.','Akun ini tidak dapat ditambahkan ke organisasi ini.'],
  TEMP_EXPIRED:['Temporary password expired. Use Forgot password.','Sandi sementara kedaluwarsa. Gunakan Lupa sandi.'],
  PASSWORD_REUSE:['Choose a different password.','Gunakan sandi yang berbeda dari sandi saat ini.'],
  CURRENT_PASSWORD:['The current password is incorrect.','Sandi saat ini tidak sesuai.'],
  MAIL_FAILED:['Delivery failed. Check email settings and try again.','Pengiriman gagal. Periksa pengaturan email dan coba lagi.'],
  SEAT_QUOTA:['Member quota reached. Ask the organization admin to free a seat or upgrade.','Kuota anggota penuh. Hubungi admin organisasi untuk mengosongkan atau menambah kuota.'],
  GROUP_TAKEN:['This group name is already in use.','Nama grup sudah digunakan.'],
  CHANGED:['This group has changed. Refresh before editing.','Grup telah berubah. Muat ulang sebelum mengedit.'],
  STORAGE:['Storage setup failed. The organization was not saved.','Penyimpanan belum siap. Pembuatan organisasi dibatalkan.'],
  INVALID:['Check the form fields.','Periksa isian formulir.'],
  UNAVAILABLE:['Cannot reach the local organization service.','Layanan organisasi lokal belum dapat diakses.'],
  CREDENTIALS:['Incorrect email or password, or too many attempts. Try again in five minutes.','Email atau sandi salah, atau terlalu banyak percobaan. Coba lagi dalam lima menit.'],
  PASSWORD:['Use 8–128 characters with upper and lower case, a number and a symbol.','Gunakan 8–128 karakter dengan huruf besar, huruf kecil, angka dan simbol.'],
  EMAIL:['Check the email address.','Periksa alamat email.'],
  EMAIL_TAKEN:['This email is registered. Log in to continue.','Email sudah terdaftar. Masuk untuk melanjutkan.'],
  SLUG_TAKEN:['This organization ID is taken. Edit the ID and try again.','ID organisasi sudah dipakai. Ubah ID lalu coba lagi.'],
  SESSION:['Your session has changed. Log in again.','Sesi berubah atau berakhir. Silakan masuk kembali.'],
  FORBIDDEN:['Access denied. Refresh to check your active organization.','Akses ditolak. Muat ulang untuk memeriksa organisasi aktif.'],
  ACCESS_DENIED:['You cannot change this account or grant this access. Refresh to see current permissions.','Anda tidak dapat mengubah akun atau memberikan akses ini. Muat ulang untuk melihat izin terbaru.'],
  INVITE:['Invitation expired, already used or not for this email.','Kode kedaluwarsa, sudah dipakai, atau untuk email lain.'],
  NOT_FOUND:['Organization or request not found.','Organisasi atau permintaan tidak ditemukan.'],
  LOGO:['Choose a valid logo image.','Pilih berkas logo yang valid.'],
  TEAM:['Add up to 30 different email addresses.','Tambahkan maksimal 30 alamat email berbeda.'],
  ALREADY_MEMBER:['Already a member of this organization.','Sudah menjadi anggota organisasi ini.'],
};

export function organizationError(code:string, en:boolean) {
  return code ? (messages[code] ?? messages.UNAVAILABLE)[en ? 0 : 1] : '';
}

export async function changeMemberPassword(actor:string,current:string,password:string,en:boolean) {
  if(!dedicated || internal) throw Error(organizationError('ACCESS_DENIED',en));
  try {
    const result=await request('change-password',{actor,current,password});
    if(!result?.success) throw Error('UNAVAILABLE');
  } catch(error) {
    const code=error instanceof Error?error.message:'UNAVAILABLE';
    if(code==='SESSION') window.location.replace(loginUrl);
    throw Error(organizationError(code,en));
  }
}

async function request(action: Action|'invitation-info'|'change-password', data:Record<string,unknown>) {
  if (dedicated) {
    if(action==='logout' && internal) {await endInternalSession();return {user:null};}
    const res = await fetch(tenantRoot+action, {
      method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:{...tenantHeaders,'Content-Type':'application/json'},
      body:JSON.stringify({slug:tenantSlug,...data}),
    });
    const payload=await res.json();
    if(!res.ok) throw Error(action!=='login' && (res.status===401 || (res.status===403 && payload.code!=='ACCESS_DENIED'))?'SESSION':payload.code);
    return action==='logout'?{user:null}:payload;
  }
  const response = await fetch('/voice-api/api/local-org/'+action, {
    method:'POST', credentials:'same-origin', cache:'no-store',
    headers:{'Content-Type':'application/json','X-Core-Organization':'local'},
    body:JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.code || 'UNAVAILABLE');
  return result;
}

export type InvitationInfo = {organization:string;role:string;email:string;registered:boolean};
export function invitationInfo(code:string):Promise<InvitationInfo> {
  return request('invitation-info',{code});
}

export async function organizationApi(action:Action, data:Record<string,unknown>):Promise<Profile|null> {
  const result=await request(action,data);
  if (!('user' in result)) throw Error('UNAVAILABLE');
  return result.user ? result : null;
}

// Rasterize the optional logo locally. Never post the original file or a blob URL.
export async function encodeLogo(blobUrl:string) {
  if (!blobUrl) return null;
  try {
    const image = new Image();
    image.src = blobUrl;
    await image.decode();
    const scale = Math.min(1, 256 / Math.max(image.width,image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1,Math.round(image.width * scale));
    canvas.height = Math.max(1,Math.round(image.height * scale));
    canvas.getContext('2d')!.drawImage(image,0,0,canvas.width,canvas.height);
    return canvas.toDataURL('image/png');
  } catch { throw Error('LOGO'); }
}
