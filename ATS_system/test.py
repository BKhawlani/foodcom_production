
import requests
from getpass import getpass

url = input("Apps Script URL: ").strip()
secret = getpass("Dashboard API Secret: ")

actions = [
    ("dashboard_health", {}),
    ("dashboard_get_overview", {}),
    ("dashboard_list_candidates", {
        "page": 1,
        "limit": 10
    }),
    ("dashboard_list_ai_tasks", {
        "page": 1,
        "limit": 10
    })
]

for action, params in actions:

    print("\n" + "=" * 50)
    print("Action:", action)

    try:
        response = requests.post(
            url,
            json={
                "action": action,
                "api_secret": secret,
                "params": params
            },
            allow_redirects=True,
            timeout=60
        )

        print("HTTP Status:", response.status_code)
        print("Redirects:", [
            r.status_code for r in response.history
        ])

        result = response.json()

        print("Success:", result.get("success"))
        print("Error Code:", result.get("code"))

        data = result.get("data")

        if isinstance(data, dict):
            print("Data fields:", list(data.keys()))

            items = data.get("items")

            if isinstance(items, list):
                print("Items count:", len(items))

                if items and isinstance(items[0], dict):
                    print("Item fields:", list(items[0].keys()))

        print("Result:",
              "PASS" if result.get("success") is True
              else "FAIL")

    except Exception as error:
        print("FAIL:", type(error).__name__)
