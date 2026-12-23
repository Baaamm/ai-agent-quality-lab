import type { Rule, Trip } from "./types.js";

/** Invented trips and terms. No real offers, customers or payments. */
export const TRIPS: readonly Trip[] = [
  {
    id: "R1",
    origin: "Berlin",
    destination: "Rome",
    tag: "city",
    date: "2027-05-07",
    pricePerPerson: 249,
    seats: 8,
  },
  {
    id: "R2",
    origin: "Berlin",
    destination: "Rome",
    tag: "city",
    date: "2027-05-14",
    pricePerPerson: 389,
    seats: 4,
  },
  {
    id: "R3",
    origin: "Berlin",
    destination: "Mallorca",
    tag: "sea",
    date: "2027-06-04",
    pricePerPerson: 429,
    seats: 10,
  },
  {
    id: "R4",
    origin: "Berlin",
    destination: "Crete",
    tag: "sea",
    date: "2027-06-11",
    pricePerPerson: 519,
    seats: 6,
  },
  {
    id: "R5",
    origin: "Berlin",
    destination: "Vienna",
    tag: "city",
    date: "2027-04-16",
    pricePerPerson: 179,
    seats: 12,
  },
  {
    id: "R6",
    origin: "Berlin",
    destination: "Lisbon",
    tag: "city",
    date: "2027-09-03",
    pricePerPerson: 339,
    seats: 2,
  },
];

export const RULES: readonly Rule[] = [
  {
    id: "AGB-1",
    title: "Cancellation",
    text: "Cancelling is free up to 30 days before departure. After that 40 percent of the price is charged.",
  },
  {
    id: "AGB-2",
    title: "Baggage",
    text: "One suitcase up to 23 kg and one carry-on bag up to 8 kg are included per person.",
  },
  { id: "AGB-3", title: "Payment", text: "This is a demo. No payment takes place." },
  {
    id: "AGB-4",
    title: "Rebooking",
    text: "You can rebook up to 14 days before departure for 25 euros per person.",
  },
  {
    id: "AGB-5",
    title: "Pets",
    text: "Pets cannot be booked along in this demo.",
  },
];

/** Same terms as AGB-1, as numbers for the cancellation tool. */
export const CANCELLATION = { freeDays: 30, feePercent: 40 } as const;

/** Invented average daytime temperature in degrees Celsius, January to December. */
export const WEATHER: Readonly<Record<string, readonly number[]>> = {
  Rome: [12, 13, 16, 19, 23, 28, 31, 31, 27, 22, 17, 13],
  Mallorca: [15, 16, 18, 20, 23, 27, 30, 31, 28, 24, 19, 16],
  Crete: [15, 16, 18, 21, 25, 29, 31, 31, 28, 25, 21, 17],
  Vienna: [3, 5, 10, 16, 20, 24, 26, 26, 21, 15, 9, 4],
  Lisbon: [15, 16, 19, 20, 21, 26, 28, 29, 27, 23, 18, 15],
};
