import sqlite3
conn = sqlite3.connect("scan_history.db")
cur = conn.cursor()
cur.execute("UPDATE scan_history SET risk = 'Moderate' WHERE risk = 'Medium'")
cur.execute("DELETE FROM scan_history WHERE risk = '' OR risk IS NULL")
conn.commit()
conn.close()
print("Database cleaned.")