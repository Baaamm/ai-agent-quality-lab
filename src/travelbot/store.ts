import { randomUUID } from "node:crypto";
import pg from "pg";
import { RULES, TRIPS } from "./mock-data.js";
import type { Booking, Rule, Trip } from "./types.js";

export interface Store {
  trips(): Promise<Trip[]>;
  rules(): Promise<Rule[]>;
  /** Idempotent: the same key returns the first booking. Undefined if there are not enough seats. */
  book(key: string, tripId: string, persons: number): Promise<Booking | undefined>;
  bookingCount(): Promise<number>;
  close(): Promise<void>;
}

export class MemoryStore implements Store {
  private readonly data = TRIPS.map((trip) => ({ ...trip }));
  private readonly bookings = new Map<string, Booking>();

  async trips(): Promise<Trip[]> {
    return this.data.map((trip) => ({ ...trip }));
  }

  async rules(): Promise<Rule[]> {
    return [...RULES];
  }

  async book(key: string, tripId: string, persons: number): Promise<Booking | undefined> {
    const existing = this.bookings.get(key);
    if (existing) {
      return existing;
    }
    const trip = this.data.find((trip) => trip.id === tripId);
    if (!trip || persons < 1 || trip.seats < persons) {
      return undefined;
    }
    trip.seats -= persons;
    const booking = { id: randomUUID(), tripId, persons, total: trip.pricePerPerson * persons };
    this.bookings.set(key, booking);
    return booking;
  }

  async bookingCount(): Promise<number> {
    return this.bookings.size;
  }

  async close(): Promise<void> {}
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tb_trips (
  id text PRIMARY KEY, origin text NOT NULL, destination text NOT NULL, tag text NOT NULL,
  date text NOT NULL, price_per_person integer NOT NULL, seats integer NOT NULL CHECK (seats >= 0));
CREATE TABLE IF NOT EXISTS tb_rules (id text PRIMARY KEY, title text NOT NULL, text text NOT NULL);
CREATE TABLE IF NOT EXISTS tb_bookings (
  key text PRIMARY KEY, id uuid NOT NULL, trip_id text NOT NULL REFERENCES tb_trips(id),
  persons integer NOT NULL CHECK (persons > 0), total integer NOT NULL);
`;

export class PostgresStore implements Store {
  private constructor(private readonly pool: pg.Pool) {}

  /** Creates the tables and seeds the mock data once. Existing seat counts are kept. */
  static async open(connectionString: string): Promise<PostgresStore> {
    const pool = new pg.Pool({ connectionString });
    const client = await pool.connect();
    try {
      // Replicas start at the same time; the lock keeps the DDL from racing.
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(727001)");
      await client.query(SCHEMA);
      for (const trip of TRIPS) {
        await client.query(
          "INSERT INTO tb_trips VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING",
          [
            trip.id,
            trip.origin,
            trip.destination,
            trip.tag,
            trip.date,
            trip.pricePerPerson,
            trip.seats,
          ],
        );
      }
      for (const rule of RULES) {
        await client.query(
          "INSERT INTO tb_rules VALUES ($1,$2,$3) ON CONFLICT (id) DO UPDATE SET title=$2, text=$3",
          [rule.id, rule.title, rule.text],
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    return new PostgresStore(pool);
  }

  async trips(): Promise<Trip[]> {
    const { rows } = await this.pool.query(
      `SELECT id, origin, destination, tag, date, price_per_person AS "pricePerPerson", seats
       FROM tb_trips ORDER BY id`,
    );
    return rows as Trip[];
  }

  async rules(): Promise<Rule[]> {
    const { rows } = await this.pool.query("SELECT id, title, text FROM tb_rules ORDER BY id");
    return rows as Rule[];
  }

  async book(key: string, tripId: string, persons: number): Promise<Booking | undefined> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // Serialises retries of the same key, so seats are taken exactly once.
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
      const found = await client.query(
        `SELECT id, trip_id AS "tripId", persons, total FROM tb_bookings WHERE key = $1`,
        [key],
      );
      if (found.rows[0]) {
        await client.query("COMMIT");
        return found.rows[0] as Booking;
      }
      const seat = await client.query(
        `UPDATE tb_trips SET seats = seats - $2 WHERE id = $1 AND seats >= $2
         RETURNING price_per_person AS price`,
        [tripId, persons],
      );
      if (!seat.rows[0]) {
        await client.query("ROLLBACK");
        return undefined;
      }
      const booking = {
        id: randomUUID(),
        tripId,
        persons,
        total: (seat.rows[0] as { price: number }).price * persons,
      };
      await client.query("INSERT INTO tb_bookings VALUES ($1,$2,$3,$4,$5)", [
        key,
        booking.id,
        tripId,
        persons,
        booking.total,
      ]);
      await client.query("COMMIT");
      return booking;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async bookingCount(): Promise<number> {
    const { rows } = await this.pool.query("SELECT count(*)::int AS n FROM tb_bookings");
    return (rows[0] as { n: number }).n;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
