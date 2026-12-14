"""Pure state rules for historical validation; persistence must lock the row.

Callers must resolve and authorize all output IDs and persist each returned
state atomically with audit events. A new candidate must be registered before
its comparison starts, invalidating any older decision immediately.
"""
from dataclasses import dataclass, replace


class ValidationConflict(ValueError):
    pass


@dataclass(frozen=True)
class ValidationState:
    active: str
    generation: int = 0
    candidate: str | None = None
    status: str = 'ready'


def start_comparison(state: ValidationState, *, candidate: str, expected_generation: int) -> ValidationState:
    if state.generation != expected_generation:
        raise ValidationConflict('VALIDATION_STALE_COMPARISON')
    if not isinstance(candidate, str) or not candidate or candidate == state.active:
        raise ValueError('VALIDATION_CANDIDATE_INVALID')
    return replace(state, generation=state.generation + 1, candidate=candidate, status='checking')


def comparison_result(state: ValidationState, *, expected_active: str, expected_generation: int,
                      candidate: str, historical_changes: int) -> ValidationState:
    if (state.active != expected_active or state.generation != expected_generation
            or state.candidate != candidate or state.status != 'checking'):
        raise ValidationConflict('VALIDATION_STALE_COMPARISON')
    if type(historical_changes) is not int or historical_changes < 0:
        raise ValueError('VALIDATION_COUNT_INVALID')
    if historical_changes:
        return replace(state, generation=state.generation + 1, status='pending')
    return ValidationState(active=candidate, generation=state.generation + 1)


def approve(state: ValidationState, *, candidate: str, expected_generation: int) -> ValidationState:
    if state.status != 'pending' or state.candidate != candidate or state.generation != expected_generation:
        raise ValidationConflict('VALIDATION_STALE_APPROVAL')
    return ValidationState(active=candidate, generation=state.generation + 1)


def reject(state: ValidationState, *, candidate: str, expected_generation: int) -> ValidationState:
    if state.status != 'pending' or state.candidate != candidate or state.generation != expected_generation:
        raise ValidationConflict('VALIDATION_STALE_APPROVAL')
    return replace(state, generation=state.generation + 1, candidate=None, status='ready')
