#![no_std]

use core::panic::PanicInfo;

#[panic_handler]
fn panic(_info: &PanicInfo) -> ! {
    loop {}
}

#[no_mangle]
pub extern "C" fn bmi_value(weight_kg: f64, height_cm: f64) -> f64 {
    if !weight_kg.is_finite() || !height_cm.is_finite() || weight_kg <= 0.0 || height_cm <= 0.0 {
        return f64::NAN;
    }
    let height_m = height_cm / 100.0;
    weight_kg / (height_m * height_m)
}

#[no_mangle]
pub extern "C" fn emi_value(principal: f64, annual_rate: f64, months: f64) -> f64 {
    if !principal.is_finite()
        || !annual_rate.is_finite()
        || !months.is_finite()
        || principal < 0.0
        || annual_rate < 0.0
        || months < 1.0
        || months > 600.0
    {
        return f64::NAN;
    }
    if principal == 0.0 {
        return 0.0;
    }

    let monthly_rate = annual_rate / 12.0;
    if monthly_rate == 0.0 {
        return principal / months;
    }

    let mut factor = 1.0;
    for _ in 0..(months as u32) {
        factor *= 1.0 + monthly_rate;
    }
    principal * monthly_rate * factor / (factor - 1.0)
}
