"""PostgreSQL storage for My Account voice enrollment."""

import base64
from uuid import UUID, uuid4

from app.services.duplicate_voice_guard import ensure_voice_is_unique
from app.services.identity_pg_repository import _connect
from app.services.native_voice_trial import read_profiles


def get_voice_profile(user_id):
    with _connect() as conn, conn.cursor() as cur:
        cur.execute("""
            SELECT voice_profile_id, model_name, model_version, sample_count,
                   is_active, created_at, updated_at
            FROM ca_identity.voice_profile
            WHERE user_id = %s AND is_active
        """, (UUID(user_id),))
        return cur.fetchone()


def save_voice_profile(payload, centroid, sample_embeddings, save_sample_files):
    user_id = UUID(payload["UserID"])
    expected = UUID(payload["ReplaceProfileID"]) if payload["ReplaceProfileID"] else None
    profile_id = uuid4()

    with _connect(write=True) as conn, conn.cursor() as cur:
        # Serialize enrollment across accounts so two matching voices cannot both pass.
        cur.execute("SELECT pg_advisory_xact_lock(72819, 1)")
        cur.execute("""
            SELECT user_id FROM ca_identity.user_account
            WHERE user_id = %s AND is_active AND NOT is_locked
            FOR NO KEY UPDATE
        """, (user_id,))
        if not cur.fetchone():
            raise ValueError("Akun tidak dapat digunakan untuk mendaftarkan suara.")

        cur.execute("""
            SELECT voice_profile_id
            FROM ca_identity.voice_profile
            WHERE user_id = %s AND is_active
        """, (user_id,))
        current = cur.fetchone()
        if (current["voice_profile_id"] if current else None) != expected:
            return {
                "success": False,
                "code": "VOICE_PROFILE_CHANGED",
                "message": "Profil suara sudah berubah. Verifikasi akun kembali sebelum mendaftar.",
            }

        ensure_voice_is_unique(
            enrolling_user_id=str(user_id),
            candidate_centroid=centroid,
            sample_embeddings=sample_embeddings,
            profiles=read_profiles(cur),
        )

        samples = save_sample_files()
        if expected is not None:
            cur.execute("""
                UPDATE ca_identity.voice_profile
                SET is_active = false, updated_at = now()
                WHERE voice_profile_id = %s AND is_active
            """, (expected,))

        cur.execute("""
            INSERT INTO ca_identity.voice_profile (
                voice_profile_id, user_id, model_name, model_version,
                embedding_dimension, centroid_embedding, threshold,
                sample_count, is_active, created_at, updated_at
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, true, now(), now())
            RETURNING voice_profile_id, model_name, model_version, sample_count,
                      is_active, updated_at
        """, (profile_id, user_id, payload["ModelName"], payload["ModelVersion"],
              payload["EmbeddingDimension"], base64.b64decode(payload["CentroidEmbeddingBase64"]),
              payload["Threshold"], len(samples)))
        profile = cur.fetchone()
        cur.executemany("""
            INSERT INTO ca_identity.voice_sample (
                voice_sample_id, voice_profile_id, sample_no, storage_path,
                duration_ms, quality_score, embedding, is_valid, created_at
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, true, now())
        """, [
            (uuid4(), profile_id, sample["SampleNo"], sample["StoragePath"],
             sample["DurationMs"], sample["QualityScore"], base64.b64decode(sample["EmbeddingBase64"]))
            for sample in samples
        ])

    return {"success": True, **profile}
