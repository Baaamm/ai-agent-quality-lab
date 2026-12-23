export type Intent = "suchen" | "regeln" | "buchen" | "beraten" | "sonstiges";

export interface Slots {
  destination?: string;
  maxBudget?: number;
  persons?: number;
  tripId?: string;
  tag?: string;
}

export interface Trip {
  id: string;
  origin: string;
  destination: string;
  tag: string;
  date: string;
  pricePerPerson: number;
  seats: number;
}

export interface Rule {
  id: string;
  title: string;
  text: string;
}

export interface Booking {
  id: string;
  tripId: string;
  persons: number;
  total: number;
}

export interface Understanding {
  intent: Intent;
  slots: Slots;
}
