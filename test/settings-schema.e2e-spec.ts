import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';

import { DataSource, QueryFailedError } from 'typeorm';

import { AppModule } from './../src/app.module.js';

// The rules the settings table keeps itself, on the schema the migrations
// produce. PostgreSQL and Redis come from Testcontainers.
describe('Settings schema (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;

  const violation = async (query: Promise<unknown>) => {
    const error: unknown = await query.then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(QueryFailedError);
    return (error as QueryFailedError & { driverError: { constraint?: string } }).driverError
      .constraint;
  };

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication();
    await app.init();
    dataSource = app.get<DataSource>(getDataSourceToken());
  });

  afterEach(async () => {
    await dataSource.query(
      `UPDATE "app_settings" SET "maintenance" = false, "maintenanceSince" = NULL`,
    );
  });

  afterAll(async () => {
    await app.close();
  });

  it('has one row, with the maintenance mode off', async () => {
    expect(
      await dataSource.query('SELECT "id", "maintenance", "maintenanceSince" FROM "app_settings"'),
    ).toEqual([{ id: 1, maintenance: false, maintenanceSince: null }]);
  });

  it('refuses a second row', async () => {
    expect(await violation(dataSource.query(`INSERT INTO "app_settings" ("id") VALUES (2)`))).toBe(
      'appSettingsSingleRowCheck',
    );
  });

  it.each([
    ['the mode on with no start', `"maintenance" = true`],
    ['a start with the mode off', `"maintenanceSince" = now()`],
  ])('refuses %s', async (_, set) => {
    expect(await violation(dataSource.query(`UPDATE "app_settings" SET ${set}`))).toBe(
      'appSettingsMaintenanceSinceCheck',
    );
  });

  it('keeps the mode on with its start', async () => {
    await dataSource.query(
      `UPDATE "app_settings" SET "maintenance" = true, "maintenanceSince" = now()`,
    );

    expect(await dataSource.query('SELECT "maintenance" FROM "app_settings"')).toEqual([
      { maintenance: true },
    ]);
  });
});
