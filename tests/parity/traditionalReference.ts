export function traditionalHealthReference() {
  const ageBand = '30-39';
  const bmi = 70 / (1.593 * 1.593);
  const bmiBand = bmi < 18.5 ? '<18.5' : bmi < 25 ? '18.5-24.9' : bmi < 30 ? '25-29.9' : '30+';
  const riskScore = 0.1 + 0.15 + 0.17 + 0.2;
  const riskBucket = riskScore < 0.35 ? 'LOW' : riskScore < 0.7 ? 'MEDIUM' : 'HIGH';
  return {
    ageBand,
    bmiBand,
    riskBucket,
    planId: 'PLN-204',
    traditionalPayload: {
      name: 'Asha Rao',
      dob: '1991-04-12',
      weightKg: 70,
      heightCm: 159.3,
      bp: '138/88',
      conditions: ['type-2 diabetes'],
      phone: '+91 9876543210',
      address: '12 MG Road, Bengaluru'
    }
  };
}

export function traditionalHealthPartialReference() {
  const full = traditionalHealthReference();
  return {
    ...full,
    traditionalPayload: {
      name: full.traditionalPayload.name,
      dob: full.traditionalPayload.dob,
      weightKg: full.traditionalPayload.weightKg,
      heightCm: full.traditionalPayload.heightCm,
      bp: full.traditionalPayload.bp,
      conditions: full.traditionalPayload.conditions
    }
  };
}

export function traditionalLoanReference() {
  const monthlyIncome = 75_000;
  const existingEmis = 12_000;
  const dti = existingEmis / monthlyIncome;
  return {
    incomeBand: '50K-1L',
    dtiBand: dti < 0.2 ? 'LOW' : dti < 0.35 ? 'MODERATE' : 'ELEVATED',
    eligible: true,
    offerId: 'OFF-305',
    traditionalPayload: {
      name: 'Ravi Kumar',
      dob: '1990-06-15',
      pan: 'ABCDE1234F',
      monthlyIncome,
      existingEmis,
      requestedLoanAmount: 500_000,
      tenureMonths: 60,
      bankStatementSummary: 25_000
    }
  };
}

export function traditionalBmiBudgetReference() {
  const bmi = 70 / (1.75 * 1.75);
  return {
    bmi: Number(bmi.toFixed(1)),
    monthlySurplus: 25_000,
    budgetRatio: 50_000 / 75_000
  };
}
