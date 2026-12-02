export interface LegalDocumentRevisions {
  terms: number;
  privacy: number;
}

// Advance a revision when that document changes substantively.
export const LEGAL_DOCUMENT_REVISIONS: Readonly<LegalDocumentRevisions> = { terms: 1, privacy: 1 };
