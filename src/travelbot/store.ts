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
    const trip = this.data.find((candidate) => candidate.id === tripId);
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

/** Any fixed number: all replicas must ask for the same lock. */
const SETUP_LOCK = 727001;

/** Runs `work` in one transaction and rolls it back if it throws. */
async function inTransaction<Result>(
  pool: pg.Pool,
  work: (client: pg.PoolClient) => Promise<Result>,
): Promise<Result> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/** Trips are only added, so booked seats survive a restart. Terms always follow the code. */
async function seedMockData(client: pg.PoolClient): Promise<void> {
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
}

async function findBooking(client: pg.PoolClient, key: string): Promise<Booking | undefined> {
  const { rows } = await client.query(
    `SELECT id, trip_id AS "tripId", persons, total FROM tb_bookings WHERE key = $1`,
    [key],
  );
  return rows[0] as Booking | undefined;
}

/** Returns the price per person, or undefined if there are not enough free seats. */
async function takeSeats(
  client: pg.PoolClient,
  tripId: string,
  persons: number,
): Promise<number | undefined> {
  const { rows } = await client.query(
    `UPDATE tb_trips SET seats = seats - $2 WHERE id = $1 AND seats >= $2
     RETURNING price_per_person AS price`,
    [tripId, persons],
  );
  return (rows[0] as { price: number } | undefined)?.price;
}

async function saveBooking(client: pg.PoolClient, key: string, booking: Booking): Promise<void> {
  const { id, tripId, persons, total } = booking;
  await client.query("INSERT INTO tb_bookings VALUES ($1,$2,$3,$4,$5)", [
    key,
    id,
    tripId,
    persons,
    total,
  ]);
}

export class PostgresStore implements Store {
  private constructor(private readonly pool: pg.Pool) {}

  /** Creates the tables and seeds the mock data once. */
  static async open(connectionString: string): Promise<PostgresStore> {
    const pool = new pg.Pool({ connectionString });
    await inTransaction(pool, async (client) => {
      // Replicas start at the same time; the lock keeps the DDL from racing.
      await client.query(`SELECT pg_advisory_xact_lock(${SETUP_LOCK})`);
      await client.query(SCHEMA);
      await seedMockData(client);
    });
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
    return inTransaction(this.pool, async (client) => {
      // Serialises retries of the same key, so seats are taken exactly once.
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
      const existing = await findBooking(client, key);
      if (existing) {
        return existing;
      }
      const price = await takeSeats(client, tripId, persons);
      if (price === undefined) {
        return undefined;
      }
      const booking = { id: randomUUID(), tripId, persons, total: price * persons };
      await saveBooking(client, key, booking);
      return booking;
    });
  }

  async bookingCount(): Promise<number> {
    const { rows } = await this.pool.query("SELECT count(*)::int AS n FROM tb_bookings");
    return (rows[0] as { n: number }).n;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
