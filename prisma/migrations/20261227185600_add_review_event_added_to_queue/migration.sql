-- Additive migration: add ADDED_TO_QUEUE value to ReviewEventType enum.
ALTER TYPE "ReviewEventType" ADD VALUE IF NOT EXISTS 'ADDED_TO_QUEUE';
