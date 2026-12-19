import { describe, expect, it } from 'vitest'
import { createUserSql, passwordSql } from './server'
import {
  hidePasswords,
  hideSecrets,
  holdsPassword,
  leaveOutSecrets,
  mentionsSecret,
  scrubError
} from './secrets'

describe('hidePasswords', () => {
  it('hides a role’s or login’s password, as each database writes it', () => {
    expect(hidePasswords("alter role shop login password 'hunter2'")).toBe(
      "alter role shop login password '•••'"
    )
    expect(hidePasswords("CREATE ROLE app WITH ENCRYPTED PASSWORD E'it''s\\'s'")).toBe(
      "CREATE ROLE app WITH ENCRYPTED PASSWORD '•••'"
    )
    expect(hidePasswords("create login app with password = N'Pa55!word'")).toBe(
      "create login app with password = '•••'"
    )
    expect(hidePasswords("SET PASSWORD FOR 'app'@'%' = 'x1'")).toBe(
      "SET PASSWORD FOR 'app'@'%' = '•••'"
    )
    expect(hidePasswords("set password = password('old')")).toBe("set password = password('•••')")
    // A column of that name, set or compared: its value is a password too.
    expect(hidePasswords("update accounts set password = 'x' where id = 1")).toBe(
      "update accounts set password = '•••' where id = 1"
    )
    expect(hidePasswords("create user 'app'@'%' identified by 'secret'")).toBe(
      "create user 'app'@'%' identified by '•••'"
    )
    expect(hidePasswords(`ALTER USER app IDENTIFIED WITH caching_sha2_password BY "s3cret"`)).toBe(
      `ALTER USER app IDENTIFIED WITH caching_sha2_password BY '•••'`
    )
  })

  it('hides a password however the literal is written', () => {
    for (const [sql, hidden] of [
      ['alter role a password $$s3cr$et$$', "alter role a password '•••'"],
      ['alter role a password $pw$it$s $$ here$pw$;', "alter role a password '•••';"],
      ["alter role a password U&'d\\0061ta'", "alter role a password '•••'"],
      [
        'create login a with password = 0x0200AB HASHED',
        "create login a with password = '•••' HASHED"
      ],
      ["set password = X'6869'", "set password = '•••'"],
      // Postgres reads the backslash as itself here: hiding to the next quote hides more, not less.
      ["alter role a password 'ab\\'; select 1; -- '", "alter role a password '•••'"]
    ]) {
      expect(hidePasswords(sql), sql).toBe(hidden)
    }
  })

  it('says which SQL holds a password, so an error about it can be left out', () => {
    expect(holdsPassword("alter role a password 'x'")).toBe(true)
    expect(holdsPassword('select * from users where password_hash is null')).toBe(false)
  })

  it('hides every one in a script, and those Susun’s server tools write', () => {
    const script = [
      createUserSql('postgres', 'a', 'one'),
      passwordSql('mysql', 'b', "t'wo"),
      createUserSql('mssql', 'c', 'three')
    ].join(';\n')
    const hidden = hidePasswords(script)
    for (const secret of ['one', "t'wo", "t''wo", 'three']) expect(hidden).not.toContain(secret)
    expect(hidden.match(/•••/g)).toHaveLength(3)
  })

  it('leaves other SQL as it is', () => {
    for (const sql of [
      "select * from users where password_hash = 'x'",
      "select 'identified by' as phrase",
      'alter role shop password null'
    ]) {
      expect(hidePasswords(sql), sql).toBe(sql)
    }
  })

  it('reads dollar-quote tags as Postgres does, case and all', () => {
    // $A$ doesn't end $a$.
    expect(hidePasswords('alter role a password $a$one $A$ two$a$ valid until 1')).toBe(
      "alter role a password '•••' valid until 1"
    )
    expect(hidePasswords('alter role a password $pässwört$x$pässwört$')).toBe(
      "alter role a password '•••'"
    )
    expect(hidePasswords('ALTER ROLE a PASSWORD $$x$$')).toBe("ALTER ROLE a PASSWORD '•••'")
  })

  it('hides all the rest when a string after it is never closed', () => {
    expect(hidePasswords("alter role a password 'never closed; select 1")).toBe(
      "alter role a password '•••'"
    )
    expect(hidePasswords('alter role a password $$never closed')).toBe(
      "alter role a password '•••'"
    )
  })

  it('leaves the error out for any statement that says password, readable or not', () => {
    expect(holdsPassword('alter role a passwrd "x" password')).toBe(true)
    expect(holdsPassword('create user x identified externally')).toBe(true)
    expect(holdsPassword('select password_hash from users')).toBe(false)
  })

  it('finds the value past comments, and bare in a connection string', () => {
    expect(hidePasswords("alter role a password /* new */ 'x1'")).toBe(
      "alter role a password /* new */ '•••'"
    )
    expect(hidePasswords("alter role a password -- new\n 'x1'")).toBe(
      "alter role a password -- new\n '•••'"
    )
    expect(hidePasswords("select dblink_connect('host=db user=a password=s3cret dbname=x')")).toBe(
      "select dblink_connect('host=db user=a password=••• dbname=x')"
    )
    expect(hidePasswords("'Server=db;Uid=a;Pwd=s3cret;'")).toBe("'Server=db;Uid=a;Pwd=•••;'")
    expect(holdsPassword("'Server=db;Pwd=x'")).toBe(true)
  })

  it('reads pwd as password, and leaves nothing of a bare value showing', () => {
    expect(hidePasswords("Pwd = 'x1'")).toBe("Pwd = '•••'")
    expect(hidePasswords("'host=db password=ab(cd)ef user=x'")).toBe(
      "'host=db password=••• user=x'"
    )
    // ODBC writes a } inside braces as }}: all of it is the value.
    expect(hidePasswords("'Driver={X};Uid=a;Pwd={s;e}}c};'")).toBe("'Driver={X};Uid=a;Pwd=•••;'")
    // A brace never closed: all the rest.
    expect(hidePasswords("'Uid=a;Pwd={s;ecret")).toBe("'Uid=a;Pwd=•••")
    expect(hidePasswords("'Driver={X};Pwd={sec ret};Uid=a'")).toBe("'Driver={X};Pwd=•••;Uid=a'")
    // MySQL's PASSWORD() is still read as a call, its argument hidden.
    expect(hidePasswords("set password = old_password('old')")).toBe(
      "set password = old_password('•••')"
    )
  })
})

describe('leaveOutSecrets', () => {
  it('leaves out a statement that mentions a secret whole, keeping its first words', () => {
    expect(leaveOutSecrets("alter role app password 'x';\nselect 1", 'postgres')).toBe(
      'alter role app … -- left out: it mentions a password or secret;\nselect 1'
    )
    // The forms the value hiding missed, each left out whole.
    for (const sql of [
      "EXEC('ALTER LOGIN a WITH PASSWORD = ''s3cret''')",
      "update u set password = crypt('s3cret', gen_salt('bf'))",
      "insert into users (name, password) values ('a','s3cret')",
      "create user a identified by's3cret'",
      "alter user a identified by 'new' replace 'old'",
      "select f(password => 's3cret')",
      "select dblink_connect('postgresql://app:s3cret@db/x')",
      "create database scoped credential c with identity = 'u', secret = 's3cret'"
    ]) {
      const out = leaveOutSecrets(sql, 'postgres')
      expect(out, sql).not.toContain('s3cret')
      expect(out, sql).not.toContain('old')
      expect(out, sql).toContain('left out')
    }
  })

  it('leaves SQL that mentions no secret as it is', () => {
    const sql = 'select * from orders;\nselect 1'
    expect(leaveOutSecrets(sql, 'postgres')).toBe(sql)
    expect(mentionsSecret('select id from secrets_audit')).toBe(false)
  })

  it('keeps nothing of a value in the stub', () => {
    expect(leaveOutSecrets("SET PASSWORD FOR 'a'@'%' = 'x'", 'mysql')).toBe(
      'SET … -- left out: it mentions a password or secret'
    )
  })
})

describe('hideSecrets', () => {
  it('hides the value where it can be sure, and leaves the statement out where not', () => {
    expect(hideSecrets("alter role app password 'x'", 'postgres')).toBe(
      "alter role app password '•••'"
    )
    expect(hideSecrets("update u set password = crypt('s3cret', gen_salt('bf'))", 'postgres')).toBe(
      'update u set … -- left out: it mentions a password or secret'
    )
    expect(
      hideSecrets("select dblink_connect('host=db user=a password=s3cret')", 'postgres')
    ).not.toContain('s3cret')
    expect(
      hideSecrets("select dblink_connect('postgresql://app:s3cret@db/x')", 'postgres')
    ).not.toContain('s3cret')
  })
})

describe('scrubError', () => {
  it('takes out the row values an error’s first line quotes', () => {
    expect(scrubError("Duplicate entry 'alice@x.com' for key 'users.email'")).toBe(
      "Duplicate entry '…' for key 'users.email'"
    )
    expect(
      scrubError(
        "Violation of UNIQUE KEY constraint 'uq'. Cannot insert duplicate key in object 'dbo.u'. The duplicate key value is (alice@x.com, 3)."
      )
    ).toContain('The duplicate key value is (…)')
    expect(scrubError("Incorrect integer value: 'abc' for column 'n' at row 1")).toBe(
      "Incorrect integer value: '…' for column 'n' at row 1"
    )
  })
})
