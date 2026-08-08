import os
from datetime import datetime
import requests
import sqlite3
from urllib.parse import quote


DB_PATH = "scan_history.db"
TXT_PATH = "scan_history.txt"

headers = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/58.0.3029.110 Safari/537.3"
}

# mode = "status"      -> plain HTTP 200/404 check. Only used for platforms that
#                          serve a REAL 404 to logged-out requests, so a 200 can
#                          be trusted to mean "profile exists".
# mode = "json_reddit" -> Reddit's public .json endpoint.
# mode = "auth_wall"   -> platform blocks/redirects unauthenticated requests
#                          categorically. We still make the request (useful for
#                          the detail string), but the verdict is ALWAYS
#                          "unverifiable" — no status code from these platforms
#                          can be trusted to mean found/not-found without a
#                          logged-in session, for a real account or a fake one.
PLATFORMS = {
    "GitHub":    {"url": "https://github.com/{u}",           "mode": "status"},
    "Reddit":    {"url": "https://reddit.com/user/{u}.json", "mode": "json_reddit"},
    "Medium":    {"url": "https://medium.com/@{u}",          "mode": "status"},
    "Pinterest": {"url": "https://pinterest.com/{u}",        "mode": "status"},
    "Twitter":   {"url": "https://twitter.com/{u}",          "mode": "auth_wall"},
    "Instagram": {"url": "https://instagram.com/{u}",        "mode": "auth_wall"},
    "LinkedIn":  {"url": "https://linkedin.com/in/{u}",      "mode": "auth_wall"},
    "Facebook":  {"url": "https://facebook.com/{u}",         "mode": "auth_wall"},
}

score_per_hit = 25
# Theoretical ceiling if every single platform came back "found". Kept only
# for reference/display — NOT used in risk calculation anymore, since that
# would silently punish/reward scans based on how many platforms happened to
# be verifiable rather than what was actually found. See calculate_risk().
max_score = len(PLATFORMS) * score_per_hit


# ------ Initializing database ------ #

def init_db():
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    cursor.execute('''
    CREATE TABLE IF NOT EXISTS scan_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp TEXT,
        username TEXT,
        score INTEGER,
        max_possible INTEGER,
        risk TEXT
    )
''')
    conn.commit()
    conn.close()


# ------ platform existence check ------ #

def check_platform(session, name, config, username):
    """
    Returns (status, detail) where status is one of:
      "found"        - platform confirmed the profile exists
      "not_found"    - platform confirmed no such profile exists
      "unverifiable" - could not be determined (auth wall, timeout, rate
                        limit, unexpected response). NEVER contributes to
                        score, in either direction.
    """
    url = config["url"].format(u=quote(username, safe=''))
    mode = config["mode"]

    if mode == "auth_wall":
        try:
            response = session.get(url, timeout=5, headers=headers, allow_redirects=True)
            return "unverifiable", f"HTTP {response.status_code} (auth wall — cannot verify without login)"
        except Exception as e:
            return "unverifiable", f"Request failed: {e}"

    try:
        response = session.get(url, timeout=5, headers=headers, allow_redirects=True)
        status = response.status_code

        if mode == "status":
            if status == 200:
                return "found", "HTTP 200"
            elif status == 404:
                return "not_found", "HTTP 404"
            else:
                # 429 rate-limited, 403 blocked, odd 3xx, 5xx, etc. — don't guess.
                return "unverifiable", f"HTTP {status} (unexpected status)"

        elif mode == "json_reddit":
            if status == 200:
                try:
                    data = response.json()
                except ValueError:
                    return "unverifiable", "HTTP 200 (invalid JSON)"
                if "data" in data and "name" in data.get("data", {}):
                    if data["data"]["name"].lower() == username.lower():
                        return "found", "HTTP 200 (confirmed via JSON)"
                    return "not_found", "HTTP 200 (username mismatch)"
                return "not_found", "HTTP 200 (no user data in response)"
            elif status == 404:
                return "not_found", "HTTP 404"
            elif status == 403:
                return "unverifiable", "HTTP 403 (rate-limited or blocked)"
            else:
                return "unverifiable", f"HTTP {status}"

        else:
            print(f"Unknown mode '{mode}' for platform '{name}'")
            return "unverifiable", f"Unknown mode '{mode}'"

    except Exception as e:
        print(f"Error checking {name}: {e}")
        return "unverifiable", f"Request failed: {e}"


def scan_platforms(username):
    """
    Returns (score, max_possible, results):
      - score: points from CONFIRMED hits only
      - max_possible: score_per_hit * (platforms that returned found/not_found
        this scan) — unverifiable platforms are excluded from the denominator
        entirely, not counted as zero
      - results: list of (platform, status, detail) tuples
    """
    result = []
    score = 0
    checkable = 0
    session = requests.Session()

    for platform, config in PLATFORMS.items():
        status, detail = check_platform(session, platform, config, username)
        result.append((platform, status, detail))

        if status == "found":
            score += score_per_hit
            checkable += 1
        elif status == "not_found":
            checkable += 1
        # "unverifiable" -> counted nowhere

    max_possible = checkable * score_per_hit
    return score, max_possible, result


def calculate_risk(score, max_possible):
    if max_possible == 0:
        return "Unknown"
    ratio = score / max_possible
    if ratio >= 0.6:
        return "High"
    elif ratio >= 0.35:
        return "Moderate"
    else:
        return "Low"


Recommendations = {
    "High": [
        "Consider changing your password immediately.",
        "Review your privacy settings on all platforms."
    ],
    "Moderate": [
        "Be cautious about the information you share online.",
        "Regularly update your security settings."
    ],
    "Low": [
        "Continue to practice good online hygiene.",
        "Stay informed about the latest security threats."
    ],
    "Unknown": [
        "Not enough platforms could be verified this scan to calculate a reliable score.",
        "Check your network connection and try again."
    ]
}

# ------ Persistence ------ #

def save_scan_history(username, score, max_possible, risk):
    timestamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    with open(TXT_PATH, "a", encoding="utf-8") as file:
        file.write(
            f"[{timestamp}] Username: {username} | "
            f"Exposure Score: {score}/{max_possible} | "
            f"Risk Level: {risk}\n"
        )

    connection = sqlite3.connect(DB_PATH)
    cursor = connection.cursor()
    cursor.execute('''
        INSERT INTO scan_history (timestamp, username, score, max_possible, risk)
        VALUES (?, ?, ?, ?, ?)
    ''', (timestamp, username, score, max_possible, risk))
    connection.commit()
    connection.close()


def view_scan_history():
    if not os.path.exists(TXT_PATH):
        print("No scan history available.")
        return

    with open(TXT_PATH, "r", encoding="utf-8") as file:
        content = file.read().strip()
        if not content:
            print("No scan history available.")
            return
        print("=== SCAN HISTORY ===")
        print(content)


def view_database_history(limit=10):
    connection = sqlite3.connect(DB_PATH)
    cursor = connection.cursor()

    cursor.execute('''
        SELECT username, score, max_possible, risk, timestamp
        FROM scan_history
        ORDER BY timestamp DESC
        LIMIT ?
    ''', (limit,))

    records = cursor.fetchall()
    if not records:
        print("No scan history found in the database.")
        connection.close()
        return

    print("=== LATEST SCAN HISTORY FROM DATABASE ===")
    for username, score, max_possible, risk, timestamp in records:
        print(f"Username: {username} | Score: {score}/{max_possible} | Risk: {risk} | Timestamp: {timestamp}")
    connection.close()


def search_username_history(username):
    connection = sqlite3.connect(DB_PATH)
    cursor = connection.cursor()

    cursor.execute('''
        SELECT username, score, max_possible, risk, timestamp
        FROM scan_history
        WHERE username = ?
        ORDER BY timestamp DESC
    ''', (username,))

    records = cursor.fetchall()
    if not records:
        print(f"No scan history found for '{username}'.")
        connection.close()
        return
    print(f"Scan history for {username}:")
    for username, score, max_possible, risk, timestamp in records:
        print(f"Username: {username} | Score: {score}/{max_possible} | Risk: {risk} | Timestamp: {timestamp}")
    connection.close()


def view_statistics():
    connection = sqlite3.connect(DB_PATH)
    cursor = connection.cursor()

    print("=== DATABASE STATISTICS ===")

    cursor.execute('SELECT COUNT(*) FROM scan_history')
    total_scans = cursor.fetchone()[0]
    print(f"Total Scans: {total_scans}")

    cursor.execute('''
                   SELECT risk, COUNT(*) FROM scan_history
                   GROUP BY risk
                   ''')
    records = cursor.fetchall()
    print("Risk Breakdown:")
    for risk, count in records:
        print(f"{risk or '<No Risk Level Assigned>'}: {count}")

    cursor.execute('''
                   SELECT username, COUNT(*) as scan_count
                     FROM scan_history
                     GROUP BY username
                     ORDER BY scan_count DESC
                     LIMIT 1
                     ''')
    top_users = cursor.fetchone()
    if top_users:
        print(f"Most frequently scanned username: {top_users[0]} ({top_users[1]} times)")
    connection.close()

# ----- CLI Flow ------ #

def prompt_user_input(question):
    return input(question).strip().lower() == 'yes'


STATUS_ICON = {"found": "✅", "not_found": "❌", "unverifiable": "❔"}


def main():
    init_db()

    while True:
        print("\n=== Privacy Scanner ===")
        print("1. Scan a username")
        print("2. View scan history (text file)")
        print("3. View scan history (database)")
        print("4. Search scan history by username")
        print("5. View statistics")
        print("6. Exit")

        choice = input("Enter your choice: ").strip()

        if choice == "1":
            username = input("Enter the username to scan: ").strip()
            if not username:
                print("Username cannot be empty.")
                continue

            score, max_possible, results = scan_platforms(username)

            print()
            for platform, status, detail in results:
                icon = STATUS_ICON[status]
                print(f"  {icon} {platform:<10} — {detail}")

            risk = calculate_risk(score, max_possible)
            save_scan_history(username, score, max_possible, risk)

            checkable = max_possible // score_per_hit if score_per_hit else 0
            print(f"\nExposure Score: {score}/{max_possible} (based on {checkable}/{len(PLATFORMS)} verifiable platforms)")
            print(f"Risk Level: {risk}")
            for rec in Recommendations[risk]:
                print(f"  - {rec}")

        elif choice == "2":
            view_scan_history()

        elif choice == "3":
            view_database_history()

        elif choice == "4":
            username = input("Enter the username to search: ").strip()
            search_username_history(username)

        elif choice == "5":
            view_statistics()

        elif choice == "6":
            print("Exiting Privacy Scanner.")
            break

        else:
            print("Invalid choice. Please try again.")


if __name__ == "__main__":
    main()