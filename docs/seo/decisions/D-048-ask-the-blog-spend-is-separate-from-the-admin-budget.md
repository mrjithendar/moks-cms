## D-48 Ask-the-Blog spend is separate from the admin budget
The brief asks for a daily public cap separate from the admin budget. Public rows (purpose `ask…`) are excluded from
the monthly admin total in both the agent's guard and v2's `budgetState`, so a busy assistant can never pause
drafting. The daily cap also bounds the public month (≤ 31 × daily).
