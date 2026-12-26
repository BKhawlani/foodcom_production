"""Canonical ATS application statuses and their candidate-list representation."""

from typing import Literal, TypeAlias

ApplicationStatus: TypeAlias = Literal[
    "RECEIVED", "UNDER_REVIEW", "INTERVIEW_REQUESTED", "INTERVIEW_SCHEDULED", "ACCEPTED", "NOT_SELECTED", "CLOSED",
]
CandidateApplicationStatus: TypeAlias = Literal[
    "received", "underReview", "closed", "interviewRequested", "interviewScheduled", "accepted", "notSelected",
]
CandidateApplicationFilterStatus: TypeAlias = Literal[
    "received", "underReview", "interviewScheduled", "accepted", "notSelected",
]

ACTIVE_APPLICATION_TRANSITIONS: dict[str, frozenset[str]] = {
    "NEW": frozenset({"RECEIVED", "UNDER_REVIEW", "INTERVIEW_SCHEDULED", "ACCEPTED", "NOT_SELECTED"}),
    "RECEIVED": frozenset({"RECEIVED", "UNDER_REVIEW", "INTERVIEW_SCHEDULED", "ACCEPTED", "NOT_SELECTED"}),
    "UNDER_REVIEW": frozenset({"UNDER_REVIEW", "INTERVIEW_SCHEDULED", "ACCEPTED", "NOT_SELECTED"}),
    "INTERVIEW_REQUESTED": frozenset({"INTERVIEW_SCHEDULED", "UNDER_REVIEW", "ACCEPTED", "NOT_SELECTED"}),
    "INTERVIEW_SCHEDULED": frozenset({"INTERVIEW_SCHEDULED", "UNDER_REVIEW", "ACCEPTED", "NOT_SELECTED"}),
    "ACCEPTED": frozenset(),
    "NOT_SELECTED": frozenset(),
    "CLOSED": frozenset(),
}

DATABASE_TO_CANDIDATE_STATUS: dict[str, CandidateApplicationStatus] = {
    "NEW": "received",
    "RECEIVED": "received",
    "UNDER_REVIEW": "underReview",
    "CLOSED": "closed",
    "INTERVIEW_REQUESTED": "interviewRequested",
    "INTERVIEW_SCHEDULED": "interviewScheduled",
    "ACCEPTED": "accepted",
    "NOT_SELECTED": "notSelected",
}
