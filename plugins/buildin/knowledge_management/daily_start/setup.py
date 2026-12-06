from setuptools import find_packages, setup

setup(
    name="corvin-daily-start",
    version="1.2.0",
    description="Daily Start: goals, shopping list, reminders and notes for the CorvinOS console",
    license="Apache-2.0",
    package_dir={"": "src"},
    packages=find_packages(where="src", include=["daily_start_core*"]),
    python_requires=">=3.11",
)
