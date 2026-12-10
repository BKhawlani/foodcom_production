import getpass
import sys

from pydantic import EmailStr, TypeAdapter, ValidationError
from sqlalchemy import select

from app.core import advisory
from app.database import new_id, session_factory
from app.database_schema import user_roles, users
from app.modules.identity.access import SUPER, hasher


def bootstrap(db, email, password, name):
    advisory(db, "identity-admin")
    if db.scalar(select(user_roles.c.user_id).where(user_roles.c.role_id == SUPER)):
        raise ValueError("Administrator already provisioned; use the approved recovery procedure.")
    if not 12 <= len(password) <= 256 or not name.strip() or len(name.strip()) > 150:
        raise ValueError("Invalid name or password length.")
    try:
        normalized = TypeAdapter(EmailStr).validate_python(email).casefold()
    except ValidationError as error:
        raise ValueError("Invalid email address.") from error
    user_id = new_id()
    db.execute(users.insert().values(id=user_id, email=normalized, name=name.strip(),
                                     password_hash=hasher.hash(password)))
    db.execute(user_roles.insert().values(user_id=user_id, role_id=SUPER))
    db.commit()
    return user_id


def main():
    if not sys.stdin.isatty():
        raise SystemExit("Run this command in an interactive terminal.")
    email = input("Administrator email: ").strip()
    name = input("Display name: ").strip()
    password = getpass.getpass("Password: ")
    if password != getpass.getpass("Confirm password: "):
        raise SystemExit("Passwords differ.")
    try:
        with session_factory()() as db:
            bootstrap(db, email, password, name)
    except ValueError as error:
        raise SystemExit(str(error)) from None
    print("Administrator provisioned.")


if __name__ == "__main__":
    main()
