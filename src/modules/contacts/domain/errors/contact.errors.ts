import { HttpStatus } from "../../../../shared/constants/http-status";
import { AppError } from "../../../../shared/errors/app.error";
import { NotFoundError } from "../../../../shared/errors/not-found.error";

export class ContactNotFoundError extends NotFoundError {
  constructor() {
    super("Contact");
  }
}

export class ContactAlreadyExistsError extends AppError {
  constructor() {
    super(
      HttpStatus.CONFLICT,
      "A contact with this phone number already exists",
      "CONTACT_ALREADY_EXISTS",
    );
  }
}

export class InvalidContactPhoneError extends AppError {
  constructor(message = "Please enter a valid E.164 phone number") {
    super(HttpStatus.BAD_REQUEST, message, "INVALID_CONTACT_PHONE");
  }
}
