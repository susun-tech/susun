import { describe, expect, it } from 'vitest'
import { dropObjectSql, editScript, objectLabel, objectTemplate } from './objects'

describe('dropObjectSql', () => {
  it('names a Postgres routine with its argument types, and a trigger with its table', () => {
    expect(
      dropObjectSql('postgres', {
        kind: 'function',
        schema: 'public',
        name: 'add',
        args: 'integer, integer'
      })
    ).toBe('drop function "public"."add"(integer, integer)')
    expect(
      dropObjectSql('postgres', { kind: 'trigger', schema: 's', name: 'stamp', table: 'books' })
    ).toBe('drop trigger "stamp" on "s"."books"')
    expect(dropObjectSql('mysql', { kind: 'procedure', name: 'p' })).toBe('drop procedure `p`')
    expect(dropObjectSql('sqlite', { kind: 'trigger', name: 't', table: 'x' })).toBe(
      'drop trigger "t"'
    )
  })
})

describe('editScript', () => {
  it('replaces in place where the database can', () => {
    expect(
      editScript(
        'postgres',
        { kind: 'function', schema: 'public', name: 'f', args: '' },
        'CREATE OR REPLACE FUNCTION public.f()\n RETURNS integer\n LANGUAGE sql\nAS $function$select 1$function$\n'
      )
    ).toBe(
      'CREATE OR REPLACE FUNCTION public.f()\n RETURNS integer\n LANGUAGE sql\nAS $function$select 1$function$;\n'
    )
    expect(
      editScript(
        'postgres',
        { kind: 'view', schema: 'public', name: 'v' },
        'create view "public"."v" as\n SELECT 1;'
      )
    ).toBe('create or replace view "public"."v" as\n SELECT 1;\n')
    expect(
      editScript(
        'mysql',
        { kind: 'view', name: 'v' },
        'CREATE ALGORITHM=UNDEFINED DEFINER=`root`@`%` SQL SECURITY DEFINER VIEW `v` AS select 1'
      )
    ).toBe(
      'create or replace ALGORITHM=UNDEFINED DEFINER=`root`@`%` SQL SECURITY DEFINER VIEW `v` AS select 1;\n'
    )
  })

  it('drops it first where the database can’t', () => {
    expect(
      editScript(
        'mysql',
        { kind: 'procedure', name: 'p' },
        'CREATE DEFINER=`root`@`%` PROCEDURE `p`()\nBEGIN\n  SELECT 1;\nEND'
      )
    ).toBe(
      "-- MySQL can't undo the drop: if the CREATE fails, the procedure is gone, with its grants.\ndrop procedure if exists `p`;\n\nCREATE DEFINER=`root`@`%` PROCEDURE `p`()\nBEGIN\n  SELECT 1;\nEND;\n"
    )
    expect(
      editScript(
        'sqlite',
        { kind: 'trigger', name: 't', table: 'b' },
        'CREATE TRIGGER t AFTER INSERT ON b BEGIN SELECT 1; END'
      )
    ).toBe(
      '-- In one transaction: if a statement fails, run rollback, and the trigger stays as it was.\nbegin;\n\ndrop trigger if exists "t";\n\nCREATE TRIGGER t AFTER INSERT ON b BEGIN SELECT 1; END;\n\ncommit;\n'
    )
    expect(
      editScript(
        'postgres',
        { kind: 'materialized view', schema: 's', name: 'm' },
        'create materialized view "s"."m" as\n SELECT 1;'
      )
    ).toBe(
      '-- In one transaction: if a statement fails, run rollback, and the materialized view stays as it was.\nbegin;\n\ndrop materialized view if exists "s"."m";\n\ncreate materialized view "s"."m" as\n SELECT 1;\n\ncommit;\n'
    )
  })
})

describe('objectLabel and objectTemplate', () => {
  it('shows a routine’s arguments', () => {
    expect(objectLabel({ kind: 'function', name: 'f', args: 'integer' })).toBe('f(integer)')
    expect(objectLabel({ kind: 'view', name: 'v' })).toBe('v')
  })

  it('starts each kind with SQL in the database’s own words', () => {
    expect(objectTemplate('postgres', 'function', 'app')).toContain(
      'create function "app"."new_function"(a integer)'
    )
    expect(objectTemplate('mysql', 'event')).toContain('create event `new_event`')
    expect(objectTemplate('sqlite', 'trigger')).toContain('create trigger "new_trigger"')
  })
})

describe('SQL Server', () => {
  it('opens a routine as CREATE OR ALTER, after any comments before it', () => {
    expect(
      editScript(
        'mssql',
        { kind: 'procedure', schema: 'dbo', name: 'p' },
        '-- keeps the lights on\nCREATE PROCEDURE dbo.p AS SELECT 1'
      )
    ).toBe('-- keeps the lights on\ncreate or alter PROCEDURE dbo.p AS SELECT 1\n')
    expect(dropObjectSql('mssql', { kind: 'trigger', schema: 'dbo', name: 't', table: 'x' })).toBe(
      'drop trigger [dbo].[t]'
    )
  })
})
