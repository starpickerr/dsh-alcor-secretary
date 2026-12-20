"""Limit reproducible semantic vectors. Never touch originals or lexical indexes."""
import time

MIB = 1024**2
DEFAULT = 64
LIMITS = (0, 16, 64, 256)
LIFETIME = 30 * 86400


def install(db):
    with db:
        db.execute('BEGIN IMMEDIATE')
        db.execute('''CREATE TABLE IF NOT EXISTS vector_policy(
            id INTEGER PRIMARY KEY CHECK(id=1), mib INTEGER, used INTEGER, paused INTEGER)''')
        db.execute('''CREATE TABLE IF NOT EXISTS vector_age(
            model TEXT, digest TEXT, created INTEGER, PRIMARY KEY(model,digest))''')
        db.execute('CREATE INDEX IF NOT EXISTS vector_expiry ON vector_age(created)')
        if not db.execute('SELECT 1 FROM vector_policy').fetchone():
            db.execute('INSERT INTO vector_policy SELECT 1,?,coalesce(sum(length(vector)),0),0 FROM embeddings',(DEFAULT,))
            db.execute('INSERT INTO vector_age SELECT model,digest,? FROM embeddings',(int(time.time()),))
        # A concurrent clear or limit change also applies to an in-flight batch.
        db.execute('''CREATE TRIGGER IF NOT EXISTS vector_limit BEFORE INSERT ON embeddings
            WHEN (SELECT paused OR used+length(new.vector)>mib*1048576 OR mib=0 FROM vector_policy)
            BEGIN SELECT RAISE(IGNORE); END''')
        db.execute("""CREATE TRIGGER IF NOT EXISTS vector_added AFTER INSERT ON embeddings BEGIN
            UPDATE vector_policy SET used=used+length(new.vector);
            INSERT INTO vector_age VALUES(new.model,new.digest,strftime('%s','now')); END""")
        db.execute('''CREATE TRIGGER IF NOT EXISTS vector_removed AFTER DELETE ON embeddings BEGIN
            UPDATE vector_policy SET used=used-length(old.vector);
            DELETE FROM vector_age WHERE model=old.model AND digest=old.digest; END''')
        trim(db)


def status(db):
    mib, used, paused = db.execute('SELECT mib,used,paused FROM vector_policy').fetchone()
    return dict(mib=mib, bytes=used, paused=bool(paused))


def trim(db):
    db.execute('DELETE FROM embeddings WHERE (model,digest) IN (SELECT model,digest FROM vector_age WHERE created<?)',
               (int(time.time())-LIFETIME,))
    policy = status(db)
    over = policy['bytes'] - policy['mib']*MIB
    if over > 0:
        db.execute('''DELETE FROM embeddings WHERE (model,digest) IN (
            SELECT model,digest FROM (SELECT model,digest,
            sum(length(vector)) OVER (ORDER BY created,model,digest ROWS UNBOUNDED PRECEDING)-length(vector) AS prior
            FROM embeddings JOIN vector_age USING(model,digest)) WHERE prior<?)''',(over,))


def configure(db, mib=None):
    if mib is None:
        db.execute('UPDATE vector_policy SET paused=1')
        db.execute('DELETE FROM embeddings')
    elif type(mib) is int and mib in LIMITS:
        db.execute('UPDATE vector_policy SET mib=?,paused=0',(mib,))
        trim(db)
    else:
        raise ValueError('无效的缓存上限。')
