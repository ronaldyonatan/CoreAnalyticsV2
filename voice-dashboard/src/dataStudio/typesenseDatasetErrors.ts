export function typesenseDatasetError(code: string): string | undefined {
  if (code === 'TYPESENSE_DATASET_DOCUMENT_LIMIT' || code === 'TYPESENSE_RESPONSE_LIMIT') return 'Collection melewati batas pembacaan: maksimal 10.000 dokumen atau respons 4 MiB. Data tidak ditampilkan sebagian.';
  if (code === 'TYPESENSE_READ_ACCESS_DENIED' || code === 'TYPESENSE_AUTH_FAILED') return 'API key Typesense tidak memiliki izin baca yang diperlukan. Periksa izin collection dan documents:export.';
  if (code === 'TYPESENSE_DIRECT_ONLY') return 'Dataset Typesense menggunakan Direct access.';
  return undefined;
}
