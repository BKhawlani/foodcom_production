"""Canonical ATS application statuses and their candidate-list representation."""

from typing import Literal, TypeAlias

ApplicationStatus: TypeAlias = Literal[
    "RECEIVED", "UNDER_REVIEW", "INTERVIEW_REQUESTED", "INTERVIEW_SCHEDULED", "ACCEPTED", "NOT_SELECTED", "CLOSED",
]
CandidateApplicationStatus: TypeAlias = Literal[
    "received", "underReview", "closed", "interviewRequested", "interviewScheduled", "accepted", "notSelected",
]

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
