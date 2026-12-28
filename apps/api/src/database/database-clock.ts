import type { PoolConnection, RowDataPacket } from 'mysql2/promise';

export async function databaseNow(connection: PoolConnection): Promise<Date> {
  const [rows] = await connection.query<(RowDataPacket & { now: Date })[]>(
    'SELECT UTC_TIMESTAMP(3) AS now',
  );
  if (!rows[0]) throw new Error('Database clock unavailable');
  return rows[0].now;
}
