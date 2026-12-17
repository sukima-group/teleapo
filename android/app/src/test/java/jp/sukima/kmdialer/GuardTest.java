package jp.sukima.kmdialer;

import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;

import org.junit.Test;

/** 端末の守り：発信・SMS してよい番号の決まり（エンジンの決まりと同じ） */
public class GuardTest {
    @Test public void 国内の番号は発信する() {
        assertNull(Guard.dialProblem("0312345678"));
        assertNull(Guard.dialProblem("0452223333"));
        assertNull(Guard.dialProblem("09011112222"));
        assertNull(Guard.dialProblem("05012345678"));
        assertNull(Guard.dialProblem("0120000111"));
        assertNull(Guard.dialProblem("0800123456"));
    }

    @Test public void 国際電話と有料の番号は発信しない() {
        assertNotNull(Guard.dialProblem("01044207946"));
        assertNotNull(Guard.dialProblem("0010101234"));
        assertNotNull(Guard.dialProblem("0570000123"));
        assertNotNull(Guard.dialProblem("0990123456"));
        assertNotNull(Guard.dialProblem("0180991234"));
    }

    @Test public void 形がおかしい番号と特別な操作は発信しない() {
        assertNotNull(Guard.dialProblem(""));
        assertNotNull(Guard.dialProblem(null));
        assertNotNull(Guard.dialProblem("110"));
        assertNotNull(Guard.dialProblem("*#06#"));
        assertNotNull(Guard.dialProblem("**21*0312345678#"));
        assertNotNull(Guard.dialProblem("123456789012"));
    }

    @Test public void SMS_は携帯の番号だけ() {
        assertNull(Guard.smsProblem("09011112222"));
        assertNull(Guard.smsProblem("08011112222"));
        assertNull(Guard.smsProblem("07011112222"));
        assertNotNull(Guard.smsProblem("0312345678"));
        assertNotNull(Guard.smsProblem("06012345678"));
        assertNotNull(Guard.smsProblem("0120000111"));
    }
}
