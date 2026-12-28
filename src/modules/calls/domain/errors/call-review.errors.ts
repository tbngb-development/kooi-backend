import { AppError } from "../../../../shared/errors/app.error";
import { ConflictError } from "../../../../shared/errors/conflict.error";
import { ForbiddenError } from "../../../../shared/errors/forbidden.error";
import { NotFoundError } from "../../../../shared/errors/not-found.error";
import { HttpStatus } from "../../../../shared/constants/http-status";

export class CallReviewNotFoundError extends NotFoundError {
  constructor() {
    super("Call");
  }
}

export class ReviewPermissionDeniedError extends ForbiddenError {
  constructor(message = "You do not have permission to perform this review action") {
    super(message);
  }
}

export class InvalidAssigneeError extends AppError {
  constructor(
    message = "Assignee must be an active member of this workspace",
  ) {
    super(HttpStatus.BAD_REQUEST, message, "INVALID_ASSIGNEE");
  }
}

export class InvalidReviewTransitionError extends ConflictError {
  constructor(message: string) {
    super(message);
    (this as { code: string }).code = "INVALID_REVIEW_TRANSITION";
  }
}

export class ReviewConflictError extends ConflictError {
  constructor(
    message = "Call review state changed concurrently. Refresh and try again.",
  ) {
    super(message);
    (this as { code: string }).code = "REVIEW_CONFLICT";
  }
}

export class AlreadyAssignedToUserError extends ConflictError {
  constructor(message = "Call is already assigned to this user") {
    super(message);
    (this as { code: string }).code = "ALREADY_ASSIGNED_TO_USER";
  }
}

export class CallNotAssignedError extends ConflictError {
  constructor(message = "Call is not currently assigned") {
    super(message);
    (this as { code: string }).code = "CALL_NOT_ASSIGNED";
  }
}
