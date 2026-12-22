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
