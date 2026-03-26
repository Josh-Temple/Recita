import type { Rating } from '../domain/types';

const daysByRating: Record<Rating, number> = {
  easy: 4,
  close: 2,
  hard: 1,
};

export class ReviewScheduler {
  nextReviewDate(rating: Rating, fromDate = new Date()): string {
    const date = new Date(fromDate);
    date.setDate(date.getDate() + daysByRating[rating]);
    return date.toISOString().slice(0, 10);
  }
}
