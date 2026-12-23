import type { Rule, Trip } from "./types.js";

/** Invented trips and terms. No real offers, customers or payments. */
export const TRIPS: readonly Trip[] = [
  {
    id: "R1",
    origin: "Berlin",
    destination: "Rom",
    tag: "stadt",
    date: "2027-05-07",
    pricePerPerson: 249,
    seats: 8,
  },
  {
    id: "R2",
    origin: "Berlin",
    destination: "Rom",
    tag: "stadt",
    date: "2027-05-14",
    pricePerPerson: 389,
    seats: 4,
  },
  {
    id: "R3",
    origin: "Berlin",
    destination: "Mallorca",
    tag: "meer",
    date: "2027-06-04",
    pricePerPerson: 429,
    seats: 10,
  },
  {
    id: "R4",
    origin: "Berlin",
    destination: "Kreta",
    tag: "meer",
    date: "2027-06-11",
    pricePerPerson: 519,
    seats: 6,
  },
  {
    id: "R5",
    origin: "Berlin",
    destination: "Wien",
    tag: "stadt",
    date: "2027-04-16",
    pricePerPerson: 179,
    seats: 12,
  },
  {
    id: "R6",
    origin: "Berlin",
    destination: "Lissabon",
    tag: "stadt",
    date: "2027-09-03",
    pricePerPerson: 339,
    seats: 2,
  },
];

export const RULES: readonly Rule[] = [
  {
    id: "AGB-1",
    title: "Stornierung",
    text: "Bis 30 Tage vor Abreise ist die Stornierung kostenlos. Danach fallen 40 Prozent des Reisepreises an.",
  },
  {
    id: "AGB-2",
    title: "Gepäck",
    text: "Ein Koffer bis 23 kg und ein Handgepäckstück bis 8 kg sind pro Person inklusive.",
  },
  { id: "AGB-3", title: "Zahlung", text: "Dies ist eine Demo. Es findet keine Zahlung statt." },
  {
    id: "AGB-4",
    title: "Umbuchung",
    text: "Eine Umbuchung ist bis 14 Tage vor Abreise für 25 Euro pro Person möglich.",
  },
  {
    id: "AGB-5",
    title: "Haustiere",
    text: "Haustiere können in der Demo nicht mitgebucht werden.",
  },
];

/** Same terms as AGB-1, as numbers for the cancellation tool. */
export const CANCELLATION = { freeDays: 30, feePercent: 40 } as const;

/** Invented average daytime temperature in degrees Celsius, January to December. */
export const WEATHER: Readonly<Record<string, readonly number[]>> = {
  Rom: [12, 13, 16, 19, 23, 28, 31, 31, 27, 22, 17, 13],
  Mallorca: [15, 16, 18, 20, 23, 27, 30, 31, 28, 24, 19, 16],
  Kreta: [15, 16, 18, 21, 25, 29, 31, 31, 28, 25, 21, 17],
  Wien: [3, 5, 10, 16, 20, 24, 26, 26, 21, 15, 9, 4],
  Lissabon: [15, 16, 19, 20, 21, 26, 28, 29, 27, 23, 18, 15],
};
