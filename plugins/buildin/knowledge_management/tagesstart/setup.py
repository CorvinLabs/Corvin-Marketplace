from setuptools import find_packages, setup

setup(
    name="corvin-tagesstart",
    version="1.0.0",
    description="Tagesstart: goals, shopping list, reminders and notes for the CorvinOS console",
    license="Apache-2.0",
    package_dir={"": "src"},
    packages=find_packages(where="src", include=["tagesstart_core*"]),
    python_requires=">=3.11",
)
