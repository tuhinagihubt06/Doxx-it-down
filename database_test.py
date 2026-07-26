import sqlite3

connection = sqlite3.connect("scan_history.db")

cursor = connection.cursor()

cursor.execute('''
                   SELECT risk, COUNT(*) FROM scan_history
                   GROUP BY risk
                   ''')

for row in cursor.fetchall():
    print(f"Risk: {row[0]}, Count: {row[1]}")
connection.close()

