package vn.smarttravel.catalog.offerings.support;

import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class FestivalGeoMatcherTests {
    private static final UUID HCMC = UUID.fromString("00000000-0000-4000-8000-000000000001");
    private static final UUID DI_AN = UUID.fromString("00000000-0000-4000-8000-000000000002");
    private static final UUID THU_DUC = UUID.fromString("00000000-0000-4000-8000-000000000003");
    private static final UUID CAN_THO = UUID.fromString("00000000-0000-4000-8000-000000000004");

    @Test
    void placeInDiAnMatchesBothDiAnAndHcmcAsConfirmed() {
        assertThat(FestivalGeoMatcher.match(DI_AN, Set.of(), Set.of(DI_AN))).isEqualTo(FestivalGeoMatcher.CONFIRMED);
        assertThat(FestivalGeoMatcher.match(DI_AN, Set.of(), Set.of(HCMC, DI_AN, THU_DUC)))
                .isEqualTo(FestivalGeoMatcher.CONFIRMED);
        assertThat(FestivalGeoMatcher.match(DI_AN, Set.of(), Set.of(THU_DUC))).isNull();
    }

    @Test
    void hcmcOnlyFestivalWithoutPlaceMatchesDiAnAsNeedsVerification() {
        assertThat(FestivalGeoMatcher.match(null, Set.of(HCMC, DI_AN, THU_DUC), Set.of(DI_AN)))
                .isEqualTo(FestivalGeoMatcher.NEEDS_VERIFICATION);
        assertThat(FestivalGeoMatcher.match(null, Set.of(HCMC, DI_AN, THU_DUC), Set.of(HCMC, DI_AN, THU_DUC)))
                .isEqualTo(FestivalGeoMatcher.CONFIRMED);
        assertThat(FestivalGeoMatcher.match(null, Set.of(DI_AN), Set.of(HCMC, DI_AN, THU_DUC)))
                .isEqualTo(FestivalGeoMatcher.CONFIRMED);
    }

    @Test
    void partialOverlapIsNeedsVerificationAndDisjointIsNull() {
        assertThat(FestivalGeoMatcher.match(null, Set.of(DI_AN, THU_DUC), Set.of(THU_DUC, CAN_THO)))
                .isEqualTo(FestivalGeoMatcher.NEEDS_VERIFICATION);
        assertThat(FestivalGeoMatcher.match(null, Set.of(CAN_THO), Set.of(HCMC, DI_AN))).isNull();
    }
}
