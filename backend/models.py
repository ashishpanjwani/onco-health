import uuid
from datetime import datetime, timezone
from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import UUID, JSONB
from sqlalchemy.orm import Mapped, mapped_column
from database import Base


class Patient(Base):
    __tablename__ = "patients"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    label: Mapped[str] = mapped_column(Text, nullable=False)
    document: Mapped[str] = mapped_column(Text, nullable=False)
    extraction: Mapped[dict] = mapped_column(JSONB, nullable=False)
    trial_matches: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    visit_prep: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Where the record came from: "document" (pasted text), "fhir" (EHR import) or "pdf" (upload)
    source: Mapped[str] = mapped_column(Text, nullable=False, default="document", server_default="document")
    external_id: Mapped[str | None] = mapped_column(Text, nullable=True, unique=True)
    display_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        onupdate=lambda: datetime.now(timezone.utc),
    )


class TrialCriteria(Base):
    """Cache of a trial's eligibility text split into individual criteria.

    Parsing is done once per trial and reused; the hash detects when the
    trial's eligibility text has changed and needs re-parsing."""

    __tablename__ = "trial_criteria"

    trial_id: Mapped[str] = mapped_column(Text, primary_key=True)
    text_hash: Mapped[str] = mapped_column(Text, nullable=False)
    criteria: Mapped[list] = mapped_column(JSONB, nullable=False)
    parsed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )


class ScreeningRun(Base):
    """One coordinator screening run: every patient checked against one trial."""

    __tablename__ = "screening_runs"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    trial_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    trial: Mapped[dict] = mapped_column(JSONB, nullable=False)
    results: Mapped[list] = mapped_column(JSONB, nullable=False)
    stats: Mapped[dict] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )


# Pipeline stages a flagged patient moves through for one trial.
CANDIDATE_STAGES = ("new", "reviewing", "referred", "consented", "enrolled", "screen_failed", "not_pursued")
CLOSED_STAGES = ("screen_failed", "not_pursued")


class Candidate(Base):
    """One patient flagged for one trial, and where they stand: new → reviewing → referred → consented → enrolled
    (or closed as screen failed / not pursued, with a reason)."""

    __tablename__ = "trial_candidates"
    __table_args__ = (UniqueConstraint("trial_id", "patient_id", name="uq_candidate_trial_patient"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    trial_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    patient_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("patients.id", ondelete="CASCADE"), nullable=False, index=True
    )
    trial: Mapped[dict] = mapped_column(JSONB, nullable=False)  # title, phase, url, site counts
    status: Mapped[str] = mapped_column(Text, nullable=False, default="new")
    verdict: Mapped[str | None] = mapped_column(Text, nullable=True)  # when flagged
    match_score: Mapped[float | None] = mapped_column(Float, nullable=True)
    origin: Mapped[str] = mapped_column(Text, nullable=False)  # screening | monitor | patient_match
    history: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)  # [{status, note, at}]
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )


class WatchedTrial(Base):
    """A trial the coordinator monitors: new and changed patients are screened against it automatically."""

    __tablename__ = "watched_trials"

    trial_id: Mapped[str] = mapped_column(Text, primary_key=True)
    trial: Mapped[dict] = mapped_column(JSONB, nullable=False)  # full normalized record, refreshed on each check
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )
    last_checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)


class KnownTrial(Base):
    """Recruiting trials already seen for the patients' cancer types, so newly opened ones can be announced."""

    __tablename__ = "known_trials"

    trial_id: Mapped[str] = mapped_column(Text, primary_key=True)
    cancer: Mapped[str] = mapped_column(Text, nullable=False)
    first_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )


class Alert(Base):
    """Something the coordinator should know about: new candidates, a new trial, changed criteria, a closed trial."""

    __tablename__ = "alerts"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    kind: Mapped[str] = mapped_column(Text, nullable=False)  # new_candidates | new_trial | criteria_changed | trial_closed | monitor_failed
    trial_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    detail: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
